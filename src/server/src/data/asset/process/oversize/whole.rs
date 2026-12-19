//! This module serialises the decodes that hold a whole image in memory.
//!
//! A progressive or multi-scan JPEG (ITU-T T.81 annex G) keeps every DCT coefficient of the image
//! until its last scan arrives, and a lossless WebP (VP8L specification) keeps every pixel of the
//! image as 32-bit ARGB, so neither can be decoded in pieces. Their memory is bounded instead by
//! running one such decode at a time across the whole server, and by refusing a decode that would
//! need more than `MAX_WHOLE_DECODE_BYTES`.

use std::sync::{Mutex, PoisonError};

/// Most memory one whole-image decode may need: 1 GiB. A decode that needs more is refused before
/// it starts, so the server holds at most this much for the checks of every upload together.
pub(super) const MAX_WHOLE_DECODE_BYTES: u64 = 1 << 30;

/// Held for the length of a whole-image decode.
static WHOLE_DECODE: Mutex<()> = Mutex::new(());

/// Runs `decode` once no other whole-image decode is running. BLOCKING: a caller that arrives while
/// another decode runs waits on its blocking-pool thread, which is where every caller runs.
pub(super) fn exclusive<R>(decode: impl FnOnce() -> R) -> R {
    // A decode that panicked leaves the lock poisoned; the lock guards no data, so it stays usable.
    let _turn = WHOLE_DECODE.lock().unwrap_or_else(PoisonError::into_inner);
    #[cfg(test)]
    ENTERED.with(|entered| entered.set(entered.get() + 1));
    decode()
}

#[cfg(test)]
thread_local! {
    /// How many whole-image decodes the current thread has started.
    pub(super) static ENTERED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
mod tests;
