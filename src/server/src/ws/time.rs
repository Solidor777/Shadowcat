//! Server time source (wall-clock unix millis).

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two deny attributes below.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::time::{SystemTime, UNIX_EPOCH};

/// Wall-clock unix milliseconds. Used for the server time source and event ts.
///
/// # Examples
///
/// ```
/// use shadowcat::ws::time::now_millis;
///
/// // Unix epoch milliseconds for any date after 1970 is strictly positive.
/// assert!(now_millis() > 0);
/// ```
pub fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod time_tests;
