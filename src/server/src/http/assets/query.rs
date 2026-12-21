//! This module serves `GET /api/worlds/{world}/assets`, the filtered, sorted, keyset-paginated
//! asset query.
//!
//! With none of the `AssetQuery` parameters present the response is the bare `Asset[]` listing.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use axum::extract::{Path, Query, State};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::Engine;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

use crate::agent::auth::Caller;
use crate::data::asset::query::{
    sort_key_of, AssetCursor, AssetFilter, AssetKind, AssetSort, AssetSortDirection, FolderFilter,
};
use crate::data::asset::Asset;
use crate::http::error::AppError;
use crate::http::AppState;

/// Default page size.
pub const DEFAULT_LIMIT: u32 = 200;
/// Largest page a caller may ask for.
pub const MAX_LIMIT: u32 = 500;
/// Longest accepted `name_regex`, in bytes.
pub const MAX_REGEX_BYTES: usize = 256;
/// Compiled-program and lazy-DFA caps for `name_regex` (1 MiB each), so an
/// adversarial pattern cannot consume unbounded memory or compile time.
const REGEX_SIZE_LIMIT: usize = 1 << 20;
/// Upper bound on SQL pages one regex query walks before returning what it
/// has (with a cursor), so a sparse match cannot scan a whole world per call.
const MAX_REGEX_PAGES: usize = 10;
/// Most ids one request may name in `ids`. A GET carries them in the URL: 100 canonical UUIDs
/// are 3.7 KB, under the 8 KB request-line limit common proxies enforce, so the filter stays a
/// plain GET parameter beside the others (cacheable, same cursor contract). A caller with more
/// ids sends several requests.
pub const MAX_IDS: usize = 100;
/// Separator between the sort key and the id inside a cursor.
const CURSOR_SEP: char = '\u{1f}';

/// Query string of `GET /api/worlds/{world}/assets`. Every field optional;
/// with none present the route answers the bare `Asset[]` listing.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::query::AssetQuery;
///
/// let q = AssetQuery {
///     q: Some("dragon".into()),
///     ..Default::default()
/// };
/// assert_eq!(q.q.as_deref(), Some("dragon"));
/// assert!(q.folder.is_none()); // every other field stays absent
/// ```
#[derive(Debug, Default, Deserialize, schemars::JsonSchema)]
pub struct AssetQuery {
    /// A folder document id, or `root`; absent = whole world.
    pub folder: Option<String>,
    /// With `folder=<id>`: include descendant folders.
    pub recursive: Option<bool>,
    /// Comma-separated tags; every one must be present.
    pub tags: Option<String>,
    /// `image` | `audio` | `pdf` | `video` | `other`.
    pub kind: Option<String>,
    /// Full-text query over the display name and every tag (explicit and
    /// derived), sanitized by `data::search::build_match`.
    pub q: Option<String>,
    /// Rust-syntax regex over the display name (size-capped).
    pub name_regex: Option<String>,
    /// `name` | `modified` | `size` (default `modified`).
    pub sort: Option<String>,
    /// `asc` | `desc` (default `asc`).
    pub dir: Option<String>,
    /// Page size, 1..=`MAX_LIMIT` (default `DEFAULT_LIMIT`).
    pub limit: Option<u32>,
    /// Opaque keyset cursor from a previous page's `next_cursor`.
    pub cursor: Option<String>,
    /// Comma-separated asset ids, at most `MAX_IDS`; only these assets can match. Present but
    /// empty matches nothing.
    pub ids: Option<String>,
}

impl AssetQuery {
    /// Whether every field is `None` (the bare-listing contract).
    fn is_bare(&self) -> bool {
        self.folder.is_none()
            && self.recursive.is_none()
            && self.tags.is_none()
            && self.kind.is_none()
            && self.q.is_none()
            && self.name_regex.is_none()
            && self.sort.is_none()
            && self.dir.is_none()
            && self.limit.is_none()
            && self.cursor.is_none()
            && self.ids.is_none()
    }
}

/// One page of query results.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::query::AssetPage;
///
/// let page = AssetPage { items: vec![], next_cursor: None };
/// assert!(page.items.is_empty());
/// assert_eq!(page.next_cursor, None); // no further page
/// ```
#[derive(Debug, Serialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct AssetPage {
    /// The page's assets, in query order.
    pub items: Vec<Asset>,
    /// Pass back as `cursor` for the next page; `None` when this is the last.
    pub next_cursor: Option<String>,
}

/// Compile `name_regex` under the size caps; a pattern over
/// `MAX_REGEX_BYTES` or one that fails to compile is a 400.
///
/// # Examples
///
/// ```
/// use shadowcat::http::assets::query::compile_regex;
///
/// let re = compile_regex("^dragon").unwrap();
/// assert!(re.is_match("dragon egg"));
/// assert!(compile_regex("(unterminated").is_err()); // invalid pattern is rejected
/// ```
pub fn compile_regex(pattern: &str) -> Result<regex::Regex, AppError> {
    if pattern.len() > MAX_REGEX_BYTES {
        return Err(AppError::BadRequest(format!(
            "name_regex longer than {MAX_REGEX_BYTES} bytes"
        )));
    }
    regex::RegexBuilder::new(pattern)
        .size_limit(REGEX_SIZE_LIMIT)
        .dfa_size_limit(REGEX_SIZE_LIMIT)
        .build()
        .map_err(|e| AppError::BadRequest(format!("invalid name_regex: {e}")))
}

/// Opaque cursor text for a keyset position.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetCursor;
/// use shadowcat::http::assets::query::encode_cursor;
///
/// let cursor = AssetCursor {
///     sort_key: "created".into(),
///     id: uuid::Uuid::nil(),
/// };
/// let text = encode_cursor(&cursor);
/// assert!(!text.is_empty());
/// assert!(!text.contains('/')); // URL-safe base64: no path-breaking characters
/// ```
pub fn encode_cursor(cursor: &AssetCursor) -> String {
    let raw = format!("{}{CURSOR_SEP}{}", cursor.sort_key, cursor.id);
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(raw)
}

/// Inverse of `encode_cursor`; a malformed cursor is a 400.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::query::AssetCursor;
/// use shadowcat::http::assets::query::{decode_cursor, encode_cursor};
///
/// let cursor = AssetCursor {
///     sort_key: "created".into(),
///     id: uuid::Uuid::nil(),
/// };
/// let round_tripped = decode_cursor(&encode_cursor(&cursor)).unwrap();
/// assert_eq!(round_tripped, cursor);
/// assert!(decode_cursor("not valid base64!!").is_err());
/// ```
pub fn decode_cursor(text: &str) -> Result<AssetCursor, AppError> {
    let bad = || AppError::BadRequest("malformed cursor".into());
    let raw = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(text)
        .map_err(|_| bad())?;
    let raw = String::from_utf8(raw).map_err(|_| bad())?;
    let (sort_key, id) = raw.rsplit_once(CURSOR_SEP).ok_or_else(bad)?;
    let id = Uuid::parse_str(id).map_err(|_| bad())?;
    Ok(AssetCursor {
        sort_key: sort_key.to_string(),
        id,
    })
}

/// The parsed, validated form of an `AssetQuery`.
struct Parsed {
    /// SQL-side filter.
    filter: AssetFilter,
    /// Sort key.
    sort: AssetSort,
    /// Sort direction.
    direction: AssetSortDirection,
    /// Page size.
    limit: u32,
    /// Start position.
    after: Option<AssetCursor>,
    /// Post-SQL name matcher.
    regex: Option<regex::Regex>,
}

/// Parse the `ids` parameter: comma-separated UUIDs, blanks skipped; more than `MAX_IDS` or a
/// malformed id is a 400.
fn parse_ids(text: &str) -> Result<Vec<Uuid>, AppError> {
    let tokens: Vec<&str> = text
        .split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.len() > MAX_IDS {
        return Err(AppError::BadRequest(format!(
            "ids names more than {MAX_IDS} assets"
        )));
    }
    tokens
        .into_iter()
        .map(|t| Uuid::parse_str(t).map_err(|_| AppError::BadRequest("ids must be uuids".into())))
        .collect()
}

/// Validate every parameter (each failure is a 400).
fn parse(q: AssetQuery) -> Result<Parsed, AppError> {
    let folder = match q.folder.as_deref() {
        None => None,
        Some("root") => Some(FolderFilter::Root),
        Some(text) => {
            let folder = Uuid::parse_str(text)
                .map_err(|_| AppError::BadRequest("folder must be a uuid or 'root'".into()))?;
            Some(FolderFilter::In {
                folder,
                recursive: q.recursive.unwrap_or(false),
            })
        }
    };
    let tags: Vec<String> = q
        .tags
        .as_deref()
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect();
    let kind = match q.kind.as_deref() {
        None => None,
        Some("image") => Some(AssetKind::Image),
        Some("audio") => Some(AssetKind::Audio),
        Some("pdf") => Some(AssetKind::Pdf),
        Some("video") => Some(AssetKind::Video),
        Some("other") => Some(AssetKind::Other),
        Some(other) => {
            return Err(AppError::BadRequest(format!("unknown kind '{other}'")));
        }
    };
    let sort = match q.sort.as_deref() {
        None | Some("modified") => AssetSort::Modified,
        Some("name") => AssetSort::Name,
        Some("size") => AssetSort::Size,
        Some(other) => {
            return Err(AppError::BadRequest(format!("unknown sort '{other}'")));
        }
    };
    let direction = match q.dir.as_deref() {
        None | Some("asc") => AssetSortDirection::Asc,
        Some("desc") => AssetSortDirection::Desc,
        Some(other) => {
            return Err(AppError::BadRequest(format!("unknown direction '{other}'")));
        }
    };
    let limit = q.limit.unwrap_or(DEFAULT_LIMIT);
    if limit == 0 || limit > MAX_LIMIT {
        return Err(AppError::BadRequest(format!(
            "limit must be 1..={MAX_LIMIT}"
        )));
    }
    let ids = q.ids.as_deref().map(parse_ids).transpose()?;
    let after = q.cursor.as_deref().map(decode_cursor).transpose()?;
    let regex = q.name_regex.as_deref().map(compile_regex).transpose()?;
    Ok(Parsed {
        filter: AssetFilter {
            folder,
            tags,
            kind,
            query: q.q.filter(|n| !n.is_empty()),
            ids,
        },
        sort,
        direction,
        limit,
        after,
        regex,
    })
}

/// `GET /api/worlds/{world}/assets` — membership-gated. With none of the `AssetQuery`
/// parameters present (`AssetQuery::is_bare`): the bare `Asset[]` listing. With any of them: an
/// `AssetPage`. The SQL filters narrow first; `name_regex` is then applied in Rust to the rows
/// the SQL selected, walking further SQL pages (up to `MAX_REGEX_PAGES`) until the page fills;
/// a `next_cursor` then names the last row tested against the pattern, so the next page begins
/// at the first untested row.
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
/// use shadowcat::http::assets::query::AssetQuery;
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
/// let user = AuthUser { id: Uuid::new_v4(), username: "member-example".into(), role: ServerRole::User };
/// let caller = Caller { user, agent: None };
/// let _ = shadowcat::http::assets::query::list(
///     axum::extract::State(state),
///     caller,
///     axum::extract::Path(Uuid::new_v4()),
///     axum::extract::Query(AssetQuery::default()),
/// )
/// .await;
/// # }
/// ```
pub async fn list(
    State(state): State<AppState>,
    Caller { user, .. }: Caller,
    Path(world): Path<Uuid>,
    Query(q): Query<AssetQuery>,
) -> Result<Response, AppError> {
    state
        .repo
        .permission_context(world, user.id, user.role)
        .await?;
    if q.is_bare() {
        return Ok(Json(state.repo.list_assets_by_world(world).await?).into_response());
    }
    Ok(Json(page(&state, world, q).await?).into_response())
}

/// One page of the assets of `world` that `q` asks for. The caller checks who may read them.
pub(crate) async fn page(
    state: &AppState,
    world: Uuid,
    q: AssetQuery,
) -> Result<AssetPage, AppError> {
    let Parsed {
        filter,
        sort,
        direction,
        limit,
        after,
        regex,
    } = parse(q)?;

    let mut items: Vec<Asset> = Vec::new();
    let mut after = after;
    let mut next_cursor = None;
    for _ in 0..MAX_REGEX_PAGES {
        // One extra row tells us whether anything follows the page.
        let mut rows = state
            .repo
            .query_assets(world, &filter, sort, direction, after.as_ref(), limit + 1)
            .await?;
        let has_more = rows.len() as u32 > limit;
        rows.truncate(limit as usize);
        let cursor_of = |a: &Asset| AssetCursor {
            sort_key: sort_key_of(a, sort),
            id: a.id,
        };
        match &regex {
            None => {
                next_cursor = if has_more {
                    rows.last().map(cursor_of)
                } else {
                    None
                };
                items = rows;
                break;
            }
            Some(re) => {
                let fetched = rows.len();
                let mut last_tested = None;
                let mut rows_untested = false;
                for (i, a) in rows.into_iter().enumerate() {
                    last_tested = Some(cursor_of(&a));
                    if re.is_match(&a.original_name) {
                        items.push(a);
                    }
                    if items.len() as u32 >= limit {
                        rows_untested = i + 1 < fetched;
                        break;
                    }
                }
                if !(has_more || rows_untested) {
                    next_cursor = None;
                    break;
                }
                next_cursor = last_tested.clone();
                if items.len() as u32 >= limit {
                    break;
                }
                after = last_tested;
            }
        }
    }
    Ok(AssetPage {
        items,
        next_cursor: next_cursor.as_ref().map(encode_cursor),
    })
}

#[cfg(test)]
mod tests;
