//! This module checks a WebP that is over the decode bound, a frame at a time, through libwebp.
//!
//! The container is split into frames with libwebp's demuxer, and each frame is decoded on its own
//! with the one-shot decoder, never through the animation decoder that composes every frame on a
//! canvas of the full image size. A frame is decoded to a band of one output row: the decoder is
//! asked for an image as wide as the frame and one row high, so it runs its whole pipeline, the
//! in-loop filter included, and keeps only a row. The width is not reduced because libwebp skips the
//! in-loop filter when both sides are scaled below three quarters.
//!
//! A lossy frame (VP8, RFC 6386) keeps memory for the width of the image, plus two planes of the
//! whole image and a lossless-compressed alpha image (VP8L) when it has an alpha channel. A lossless
//! frame (VP8L) keeps the whole image as 32-bit ARGB. A lossless frame and a lossy frame with alpha
//! are decoded one whole-image decode at a time across the server, and refused when their estimate
//! (`whole_decode_bytes`) is over `MAX_WHOLE_DECODE_BYTES`. The estimate follows the header: a
//! lossless frame's Huffman tables, whose size the header does not state, are not in it.

use std::fs::File;
use std::io::{Read, Seek};

use libwebp_sys as webp;

use super::whole::{exclusive, MAX_WHOLE_DECODE_BYTES};
use super::{cannot_check, damaged_image};
use crate::data::asset::AssetError;

/// `WebPBitstreamFeatures::format` of a lossy frame.
const FORMAT_LOSSY: i32 = 1;
/// `WebPBitstreamFeatures::format` of a lossless frame.
const FORMAT_LOSSLESS: i32 = 2;

/// Rows of ARGB pixels the lossless decoder keeps besides the image, to transform a band of rows at
/// a time (libwebp `NUM_ARGB_CACHE_ROWS`, 16) plus the row above it.
const LOSSLESS_CACHE_ROWS: u64 = 17;

/// Decodes every frame of the WebP in `file` (BLOCKING). `AssetError::Rejected` when it is damaged,
/// or when a frame is too large to decode whole.
pub(super) fn check(mut file: File) -> Result<(), AssetError> {
    let refused = |e: &dyn std::fmt::Display| damaged_image(format!("over the decode bound: {e}"));
    file.rewind()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let container =
        Demuxer::new(&bytes).ok_or_else(|| refused(&"the WebP container is damaged"))?;
    let frames = container.frame_count();
    let mut frame = Frame::first(&container).ok_or_else(|| refused(&"the WebP holds no frame"))?;
    let mut decoded = 0;
    loop {
        decode_frame(frame.fragment())?;
        decoded += 1;
        if !frame.advance() {
            break;
        }
    }
    if decoded == frames {
        Ok(())
    } else {
        Err(refused(&"the WebP states more frames than it holds"))
    }
}

/// Bytes libwebp's VP8L decoder holds for an image of `width` x `height` pixels (VP8L
/// specification, "Transforms" and "Meta prefix codes"): one 32-bit ARGB value per pixel
/// (`AllocateInternalBuffers32b`), a few rows of cache, and up to three sub-images (the predictor,
/// the cross-color and the meta prefix image) of one 32-bit value per block of at least 4 x 4
/// pixels. It excludes the Huffman tables.
fn argb_decode_bytes(width: u64, height: u64) -> u64 {
    let sub_image = 4 * width.div_ceil(4) * height.div_ceil(4);
    4 * width * height + 4 * width * LOSSLESS_CACHE_ROWS + 3 * sub_image
}

/// Memory libwebp holds to decode a frame of `width` x `height` pixels, or `None` when the memory
/// depends on the width alone.
///
/// A lossless frame holds `argb_decode_bytes`. A lossy frame with alpha holds the alpha plane
/// twice, a byte per pixel each (`AllocateMemory` in the frame decoder, and `AllocateAlphaPlane`
/// for the alpha decoder), and its alpha channel is a VP8L image that the alpha decoder holds as
/// 32-bit ARGB (`AllocateInternalBuffers32b`) unless it is a palette-only image that fits one byte
/// per pixel. The worst case, the ARGB one, is counted for every lossy frame with alpha.
fn whole_decode_bytes(format: i32, has_alpha: bool, width: u64, height: u64) -> Option<u64> {
    match format {
        FORMAT_LOSSLESS => Some(argb_decode_bytes(width, height)),
        FORMAT_LOSSY if has_alpha => Some(2 * width * height + argb_decode_bytes(width, height)),
        _ => None,
    }
}

/// Decodes one frame (the bytes of its image chunk and of its alpha chunk, as the demuxer yields
/// them) to a single output row.
fn decode_frame(fragment: &[u8]) -> Result<(), AssetError> {
    let refused = |e: &dyn std::fmt::Display| damaged_image(format!("over the decode bound: {e}"));
    let mut features = std::mem::MaybeUninit::<webp::WebPBitstreamFeatures>::zeroed();
    // SAFETY: `fragment` is a live slice of the given length and `features` is a writable struct.
    let status =
        unsafe { webp::WebPGetFeatures(fragment.as_ptr(), fragment.len(), features.as_mut_ptr()) };
    if status != webp::VP8StatusCode::VP8_STATUS_OK {
        return Err(refused(&format!(
            "a frame header does not read ({status:?})"
        )));
    }
    // SAFETY: `WebPGetFeatures` returned OK, so it wrote every field.
    let features = unsafe { features.assume_init() };
    let (width, height) = (features.width as u64, features.height as u64);
    match whole_decode_bytes(features.format, features.has_alpha != 0, width, height) {
        Some(need) if need > MAX_WHOLE_DECODE_BYTES => Err(cannot_check(
            "a lossless WebP, or a lossy WebP with transparency, of this size needs more than 1 GiB of memory to read",
            "Re-save it as a lossy WebP without transparency, or as an ordinary (baseline) JPEG, and upload it again.",
        )),
        Some(_) => exclusive(|| decode_to_row(fragment, features.width)).map_err(|e| refused(&e)),
        None => decode_to_row(fragment, features.width).map_err(|e| refused(&e)),
    }
}

/// Decodes `fragment`, a frame `width` pixels wide, to an RGBA image `width` pixels wide and one
/// row high.
fn decode_to_row(fragment: &[u8], width: i32) -> Result<(), String> {
    let mut config =
        webp::WebPDecoderConfig::new().map_err(|()| "the decoder did not start".to_string())?;
    let mut row = vec![0u8; width as usize * 4];
    config.options.use_scaling = 1;
    config.options.scaled_width = width;
    config.options.scaled_height = 1;
    config.output.colorspace = webp::WEBP_CSP_MODE::MODE_RGBA;
    config.output.is_external_memory = 1;
    config.output.u.RGBA = webp::WebPRGBABuffer {
        rgba: row.as_mut_ptr(),
        stride: width * 4,
        size: row.len(),
    };
    // SAFETY: `fragment` is a live slice of the given length; `config` was initialised by
    // `WebPDecoderConfig::new` and its output points at `row`, which holds `size` bytes and
    // outlives the call. The output buffer is external, so the decoder frees nothing of it.
    let status = unsafe { webp::WebPDecode(fragment.as_ptr(), fragment.len(), &mut config) };
    if status == webp::VP8StatusCode::VP8_STATUS_OK {
        Ok(())
    } else {
        Err(format!("a frame does not decode ({status:?})"))
    }
}

/// A libwebp demuxer over a complete WebP file, deleted on drop.
struct Demuxer<'bytes> {
    /// The demuxer, never null.
    raw: *mut webp::WebPDemuxer,
    /// Ties the demuxer to the bytes it reads, which it does not copy.
    _bytes: std::marker::PhantomData<&'bytes [u8]>,
}

impl<'bytes> Demuxer<'bytes> {
    /// Demuxes `bytes`, which must be a whole WebP file: `None` when the file is cut short or its
    /// container is damaged.
    fn new(bytes: &'bytes [u8]) -> Option<Self> {
        let data = webp::WebPData {
            bytes: bytes.as_ptr(),
            size: bytes.len(),
        };
        // SAFETY: `data` describes a live slice that outlives the demuxer (`'bytes`); the demuxer
        // reads it in place. A zero `allow_partial` makes a file that is not complete a failure.
        let raw = unsafe {
            webp::WebPDemuxInternal(
                &data,
                0,
                std::ptr::null_mut(),
                webp::WEBP_DEMUX_ABI_VERSION as i32,
            )
        };
        (!raw.is_null()).then_some(Self {
            raw,
            _bytes: std::marker::PhantomData,
        })
    }

    /// The number of frames the container states.
    fn frame_count(&self) -> u32 {
        // SAFETY: `raw` is a live demuxer.
        unsafe { webp::WebPDemuxGetI(self.raw, webp::WebPFormatFeature::WEBP_FF_FRAME_COUNT) }
    }
}

impl Drop for Demuxer<'_> {
    /// Deletes the demuxer.
    fn drop(&mut self) {
        // SAFETY: `raw` is a live demuxer, deleted once.
        unsafe { webp::WebPDemuxDelete(self.raw) }
    }
}

/// A position on one frame of a demuxed WebP, released on drop.
struct Frame<'demuxer> {
    /// The iterator libwebp fills in.
    iterator: webp::WebPIterator,
    /// Ties the iterator, whose fragment points into the demuxer's bytes, to the demuxer.
    _demuxer: std::marker::PhantomData<&'demuxer Demuxer<'demuxer>>,
}

impl<'demuxer> Frame<'demuxer> {
    /// The first frame of `demuxer`, or `None` when it holds none.
    fn first(demuxer: &'demuxer Demuxer<'_>) -> Option<Self> {
        let mut iterator = std::mem::MaybeUninit::<webp::WebPIterator>::zeroed();
        // SAFETY: `raw` is a live demuxer and `iterator` a writable, zeroed iterator, as the
        // demuxer API requires of an iterator it has not yet filled.
        let found = unsafe { webp::WebPDemuxGetFrame(demuxer.raw, 1, iterator.as_mut_ptr()) };
        (found != 0).then(|| Self {
            // SAFETY: a nonzero return means libwebp filled the iterator.
            iterator: unsafe { iterator.assume_init() },
            _demuxer: std::marker::PhantomData,
        })
    }

    /// The bytes of the current frame's image and alpha chunks.
    fn fragment(&self) -> &[u8] {
        // SAFETY: libwebp filled `fragment` with a pointer and length into the bytes the demuxer
        // reads, which outlive `self`.
        unsafe {
            std::slice::from_raw_parts(self.iterator.fragment.bytes, self.iterator.fragment.size)
        }
    }

    /// Moves to the next frame; `false` when this was the last.
    fn advance(&mut self) -> bool {
        // SAFETY: `iterator` was filled by `WebPDemuxGetFrame` and not yet released.
        unsafe { webp::WebPDemuxNextFrame(&mut self.iterator) != 0 }
    }
}

impl Drop for Frame<'_> {
    /// Releases the iterator.
    fn drop(&mut self) {
        // SAFETY: `iterator` was filled by `WebPDemuxGetFrame` and is released once.
        unsafe { webp::WebPDemuxReleaseIterator(&mut self.iterator) }
    }
}
