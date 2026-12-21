//! This module is the shared sliding-window throttle for the Argon2-verifying auth endpoints
//! (`/api/login`, `/api/invites/accept`, `/api/account/password`), for world creation and for agent
//! keys that fail their check.
//!
//! Keys are opaque strings composed by the callers (`login:u:<username>`, `login:ip:<ip>`,
//! `invite:u:<uuid>`, `invite:ip:<ip>`, `password_change:u:<uuid>`, `world_create:u:<uuid>`, `agent-key:id:<uuid>`,
//! `agent-key:ip:<ip>`). INVARIANT (no enumeration
//! oracle): identity keys count attempts against unknown identities exactly like known ones, and
//! callers return one uniform 429 — the throttle must never behave differently for an identity
//! that exists.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::collections::HashMap;
use std::sync::Mutex;

/// Per-identity login budget (trailing 60 s). Bounds targeted credential
/// stuffing on one account while leaving interactive retry usable.
pub const LOGIN_PER_MIN_PER_IDENTITY: usize = 10;
/// Per-IP login budget — bounds identity-rotating stuffing from one address.
pub const LOGIN_PER_MIN_PER_IP: usize = 30;
/// Per-account invite-redemption budget (the caller is authenticated).
pub const INVITE_PER_MIN_PER_ACCOUNT: usize = 10;
/// Per-IP invite-redemption budget.
pub const INVITE_PER_MIN_PER_IP: usize = 30;
/// Per-account world-creation budget (trailing 60 s). `create_world` requires only an
/// authenticated `AuthUser` with no per-world capability check, so an unthrottled account
/// could mint unbounded worlds (each seeding a full config-doc set via `apply_intent`),
/// exhausting storage/DB rows with no signal beyond ordinary write volume. Sized well above
/// legitimate interactive use while still bounding a scripted flood to one order of magnitude
/// per minute.
pub const WORLD_CREATE_PER_MIN_PER_ACCOUNT: usize = 10;
/// Per-account change-own-password budget (trailing 60 s). The caller is authenticated, but a
/// stolen session cookie must not guess the current password at Argon2 speed; every attempt,
/// successful or not, spends one unit, as in `login`.
pub const PASSWORD_CHANGE_PER_MIN_PER_ACCOUNT: usize = 10;
/// Tracked-key capacity. Unauthenticated input mints identity keys, so the map
/// must be bounded; per-IP budgets cap the mint rate per address, and on
/// overflow new keys FAIL CLOSED (throttled) rather than evicting live state.
pub const MAX_TRACKED_KEYS: usize = 65_536;

/// The trailing sliding-window width.
const WINDOW_MS: i64 = 60_000;

/// Sliding-window budgets for login/invite abuse, keyed by opaque strings
/// (`login:u:<username>`, `login:ip:<addr>`, ...). Fails closed at capacity.
///
/// # Examples
///
/// ```
/// use shadowcat::http::throttle::AuthThrottle;
///
/// let throttle = AuthThrottle::default();
/// assert!(throttle.check("login:u:example", 0, 1));
/// ```
pub struct AuthThrottle {
    /// Per-key hit timestamps within the window.
    hits: Mutex<HashMap<String, Vec<i64>>>,
    /// Tracked-key bound (`MAX_TRACKED_KEYS`); new keys throttle on overflow.
    capacity: usize,
}

impl AuthThrottle {
    /// A limiter at the production capacity bound.
    ///
    /// # Examples
    ///
    /// ```
    /// let t = shadowcat::http::throttle::AuthThrottle::new();
    /// assert!(t.check("login:u:testuser-01", 0, 5)); // first hit within budget
    /// ```
    pub fn new() -> Self {
        Self {
            hits: Mutex::new(HashMap::new()),
            capacity: MAX_TRACKED_KEYS,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_capacity_for_test(capacity: usize) -> Self {
        Self {
            hits: Mutex::new(HashMap::new()),
            capacity,
        }
    }

    /// Record an attempt under `key` at `now_ms`; `true` iff within `per_min`
    /// over the trailing 60 s. At capacity, expired keys are swept first; if
    /// the map is still full a NEW key is refused (fail closed).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::http::throttle::AuthThrottle;
    ///
    /// let t = AuthThrottle::new();
    /// assert!(t.check("login:u:example", 0, 3));
    /// assert!(t.check("login:u:example", 100, 3));
    /// assert!(t.check("login:u:example", 200, 3));
    /// // A 4th hit within the trailing 60s window exceeds the per_min=3 budget.
    /// assert!(!t.check("login:u:example", 300, 3));
    /// ```
    pub fn check(&self, key: &str, now_ms: i64, per_min: usize) -> bool {
        let cutoff = now_ms - WINDOW_MS;
        let mut map = self.hits.lock().expect("auth-throttle mutex poisoned");
        if !map.contains_key(key) && map.len() >= self.capacity {
            map.retain(|_, v| v.iter().any(|&t| t > cutoff));
            if map.len() >= self.capacity {
                return false;
            }
        }
        let v = map.entry(key.to_owned()).or_default();
        v.retain(|&t| t > cutoff);
        if v.len() >= per_min {
            return false;
        }
        v.push(now_ms);
        true
    }

    /// Whether `key` has no attempt left in the trailing 60 s. Records nothing, so a caller that
    /// counts only failures can ask first and call `check` when the attempt fails.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::http::throttle::AuthThrottle;
    ///
    /// let t = AuthThrottle::new();
    /// assert!(!t.exhausted("agent-key:ip:192.0.2.1", 0, 1));
    /// t.check("agent-key:ip:192.0.2.1", 0, 1);
    /// assert!(t.exhausted("agent-key:ip:192.0.2.1", 1, 1));
    /// ```
    pub fn exhausted(&self, key: &str, now_ms: i64, per_min: usize) -> bool {
        let cutoff = now_ms - WINDOW_MS;
        let map = self.hits.lock().expect("auth-throttle mutex poisoned");
        let recent = map
            .get(key)
            .map_or(0, |v| v.iter().filter(|&&t| t > cutoff).count());
        recent >= per_min
    }
}

impl Default for AuthThrottle {
    fn default() -> Self {
        Self::new()
    }
}

/// Infallible client-IP extractor: `Some` when the server is served with connect-info (production,
/// via `http::into_service`, which supplies `ConnectInfo<ConnMeta>`), `None` under the axum-test
/// mock transport — IP throttling degrades to identity-only there, never a 500. Behind a
/// configured trusted reverse proxy (`Config::trusted_proxies`), resolves through
/// `X-Forwarded-For` instead of the raw TCP peer — see `resolve_client_ip`'s doc for the exact
/// trust-walk algorithm. With `trusted_proxies` empty no peer is trusted, so the client address is
/// the raw TCP peer.
///
/// # Examples
///
/// ```
/// use shadowcat::http::throttle::ClientIp;
///
/// let ip = ClientIp(Some("203.0.113.9".parse().unwrap()));
/// assert_eq!(ip.0, Some("203.0.113.9".parse().unwrap()));
/// ```
pub struct ClientIp(pub Option<std::net::IpAddr>);

impl axum::extract::FromRequestParts<crate::http::AppState> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut axum::http::request::Parts,
        state: &crate::http::AppState,
    ) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<axum::extract::ConnectInfo<crate::tls::ConnMeta>>()
            .map(|ci| ci.0.peer.ip());
        let Some(peer) = peer else {
            return Ok(ClientIp(None));
        };
        if !state.config.is_trusted_proxy(peer) {
            return Ok(ClientIp(Some(peer)));
        }
        let forwarded = parts
            .headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok());
        Ok(ClientIp(Some(resolve_client_ip(
            peer,
            forwarded,
            &state.config,
        ))))
    }
}

/// Resolves the real client address from `peer` (the already-verified-trusted immediate TCP peer)
/// and `forwarded` (the raw `X-Forwarded-For` header value, if present), walking entries
/// right-to-left (nearest hop first) against `config.is_trusted_proxy`: each trusted-proxy entry
/// is a hop to skip past; the first non-trusted or unparseable entry is the client. Falls back to
/// `peer` if the header is absent/empty, or every entry turns out to be a trusted-proxy address.
/// The result is always in canonical form (`IpAddr::to_canonical`).
///
/// # Examples
///
/// ```
/// use shadowcat::config::Config;
/// use shadowcat::http::throttle::resolve_client_ip;
///
/// let cfg = Config { trusted_proxies: vec!["10.0.0.1".parse().unwrap()], ..Default::default() };
/// let peer = "10.0.0.1".parse().unwrap();
/// let real = resolve_client_ip(peer, Some("203.0.113.9"), &cfg);
/// assert_eq!(real, "203.0.113.9".parse::<std::net::IpAddr>().unwrap());
/// ```
pub fn resolve_client_ip(
    peer: std::net::IpAddr,
    forwarded: Option<&str>,
    config: &crate::config::Config,
) -> std::net::IpAddr {
    // Both the peer and a forwarded entry come back canonical (an IPv4-mapped IPv6 address becomes
    // its IPv4 form), so per-client throttle keys never split one host across two spellings.
    let peer = peer.to_canonical();
    let Some(header) = forwarded else { return peer };
    let entries: Vec<&str> = header
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    for entry in entries.iter().rev() {
        match entry.parse::<std::net::IpAddr>() {
            Ok(ip) if config.is_trusted_proxy(ip) => continue, // another trusted hop; keep walking left
            Ok(ip) => return ip.to_canonical(), // first non-trusted entry: the real client
            Err(_) => return peer, // malformed entry: fail safe to the verified TCP peer
        }
    }
    peer // every entry was itself a trusted proxy (or the header was empty) — fall back
}

#[cfg(test)]
mod tests;
