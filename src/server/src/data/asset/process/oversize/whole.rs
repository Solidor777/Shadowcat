//! This module serialises the decodes that hold a whole image in memory.
//!
//! A progressive or multi-scan JPEG (ITU-T T.81 annex G) keeps every DCT coefficient of the image
//! until its last scan arrives, a lossless WebP (VP8L specification) keeps every pixel of the
//! image as 32-bit ARGB, and a lossy WebP with alpha can keep its alpha channel the same way, so
//! none of them can be decoded in pieces. Such a decode is refused when its estimate (computed from the
//! header by each format's module) is over `MAX_WHOLE_DECODE_BYTES`, and runs one whole-image
//! decode at a time across the whole server. Neither limit covers the whole server's memory: a
//! decode in pieces (a baseline JPEG, a PNG, a lossy WebP without alpha) runs beside a whole-image
//! decode and beside other decodes in pieces, and the estimates count what the header states, not
//! tables whose size it does not (the Huffman tables of a lossless WebP).

use std::sync::{Mutex, PoisonError};

/// Most memory one whole-image decode may be estimated to need: 1 GiB. A decode whose estimate is
/// over it is refused before it starts, and only one whole-image decode runs at a time.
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
