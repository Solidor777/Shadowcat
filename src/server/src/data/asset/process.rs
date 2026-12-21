//! This module converts image uploads and writes their derivatives.
//!
//! `process_staged` dispatches audio uploads to the `audio` submodule. Image conversion re-encodes
//! a staged upload as WebP (original retained beside it when configured) and writes thumb/preview
//! derivatives. The audio transcode writes sibling derivatives off the untouched canonical. The
//! decode and encode functions (`process_staged`, `write_derivatives`, `generate_grid_sheet`) are
//! BLOCKING (`image` decode/encode is CPU-bound), so callers run them under
//! `tokio::task::spawn_blocking`.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

pub mod audio;
mod identify;
mod oversize;

use super::{AssetError, AssetMeta};
use crate::trash::Trash;
use image::imageops::FilterType;
use image::{AnimationDecoder, DynamicImage, Frame, ImageDecoder, ImageReader};
use serde::{Deserialize, Serialize};
use std::io::{self, BufReader};
use std::path::{Path, PathBuf};
use ts_rs::TS;

/// Longest axis of the `thumb` derivative, in pixels.
pub const THUMB_PX: u32 = 128;
/// Longest axis of the `preview` derivative, in pixels.
pub const PREVIEW_PX: u32 = 512;
/// libwebp quality for a lossy canonical (JPEG-class sources).
pub const LOSSY_QUALITY: f32 = 85.0;
/// libwebp quality for lossy derivatives; lower than the canonical because a
/// derivative is a preview, never the served art.
const DERIVATIVE_QUALITY: f32 = 80.0;
/// MIME type of every converted canonical and every derivative.
pub const WEBP_CONTENT_TYPE: &str = "image/webp";
/// Largest axis any decode admits; a header declaring more is refused before
/// a pixel buffer exists and the file is stored without a conversion.
pub const MAX_DECODE_AXIS_PX: u32 = 16_384;
/// Largest pixel-buffer allocation any decode admits (256 MiB) — well under
/// the `image` crate's 512 MiB default, pinned here rather than inherited
/// because the crate documents its default as subject to change, and the
/// chat link-preview path reaches this decoder without elevated privilege.
pub const MAX_DECODE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;

/// The bound every decoder and animation probe in this module runs under.
fn decode_limits() -> image::Limits {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_DECODE_AXIS_PX);
    limits.max_image_height = Some(MAX_DECODE_AXIS_PX);
    limits.max_alloc = Some(MAX_DECODE_ALLOC_BYTES);
    limits
}

/// Decodes `bytes` fully under `decode_limits`, discarding the pixels. A JPEG is first checked to
/// reach its end, as an asset upload of a JPEG is. `Ok` when the bytes are a decodable image within
/// the bound, otherwise the decoder's message. A caller that stores uploaded image bytes verbatim
/// (the account avatar) runs this first so a decompression bomb is refused before it is stored and
/// later served. BLOCKING (CPU-bound decode); async callers run it under
/// `tokio::task::spawn_blocking`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::check_decodable;
///
/// assert!(check_decodable(b"not an image").is_err());
/// ```
pub fn check_decodable(bytes: &[u8]) -> Result<(), String> {
    // A cut-short JPEG decodes with the missing part grey, so it is checked to reach its end first.
    if bytes.starts_with(&[0xFF, 0xD8]) {
        identify::check_jpeg(bytes).map_err(|e| e.to_string())?;
    }
    let mut reader = ImageReader::new(io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    reader.limits(decode_limits());
    reader.decode().map(|_| ()).map_err(|e| e.to_string())
}

/// Bytes in a mebibyte, the unit the size-limit message states the limit in.
const MIB: u64 = 1024 * 1024;

/// `AssetError::Rejected` when an image file of `staged_bytes` bytes is larger than `max`, the
/// host's image size limit (`Config::image_max_bytes`); the message names the limit.
fn refuse_over_image_limit(staged_bytes: u64, max: u64) -> Result<(), AssetError> {
    if staged_bytes <= max {
        return Ok(());
    }
    let limit = if max.is_multiple_of(MIB) {
        format!("{} MB", max / MIB)
    } else {
        format!("{max} bytes")
    };
    Err(AssetError::Rejected(format!(
        "This image is larger than the server's {limit} limit for images."
    )))
}

/// File-name suffix of the retained original beside the canonical.
const ORIGINAL_SUFFIX: &str = ".orig";
/// File-name suffix of the server-derived grid-sheet image (animated sources only).
const SHEET_SUFFIX: &str = ".sheet.webp";
/// File-name suffix of the server-derived grid-sheet's timing/geometry sidecar.
const SHEET_JSON_SUFFIX: &str = ".sheet.json";
/// Longest axis (px) the grid sheet's FULL tiled image may reach; frames are downscaled
/// uniformly (never upscaled) when the near-square tiling would exceed it.
const SHEET_MAX_PX: u32 = 4096;
/// Floor applied to every decoded frame's display duration — a zero-delay frame would
/// otherwise stall per-frame playback timing (the browser's own GIF clamp is the same order
/// of magnitude).
const MIN_FRAME_MS: u32 = 100;

/// Every artifact that can sit beside a canonical: the retained original, the two image
/// derivatives, the two audio derivatives, and the two grid-sheet siblings (animated sources
/// only). The single statement of the sibling set — commit, replace, delete and export all
/// iterate this rather than re-spelling it. The world bundle accepts exactly this set under
/// `assets/<id><suffix>`.
pub const SIBLING_SUFFIXES: [&str; 7] = [
    ORIGINAL_SUFFIX,
    ".thumb.webp",
    ".preview.webp",
    audio::OPUS_SUFFIX,
    audio::WEBM_SUFFIX,
    SHEET_SUFFIX,
    SHEET_JSON_SUFFIX,
];

/// A derivative size class.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::{derivative_path, Variant};
/// use std::path::Path;
///
/// let canonical = Path::new("assets").join("uuid");
/// let thumb = derivative_path(&canonical, Variant::Thumb);
/// assert!(thumb.to_string_lossy().ends_with(".thumb.webp"));
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Variant {
    /// Grid tile (`THUMB_PX`).
    Thumb,
    /// Detail pane (`PREVIEW_PX`).
    Preview,
}

impl Variant {
    /// File-name suffix appended to the canonical path.
    fn suffix(self) -> &'static str {
        match self {
            Variant::Thumb => ".thumb.webp",
            Variant::Preview => ".preview.webp",
        }
    }

    /// Longest-axis bound in pixels.
    fn max_px(self) -> u32 {
        match self {
            Variant::Thumb => THUMB_PX,
            Variant::Preview => PREVIEW_PX,
        }
    }
}

/// `path` with `suffix` appended to its final component (`<uuid>` →
/// `<uuid>.thumb.webp`), keeping the directory. Built on the OS string, never
/// a separator literal, so it is the same on every platform. `pub(crate)`:
/// `http::assets` resolves the Opus siblings through the same seam — never a
/// re-spelled suffix join.
pub(crate) fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_owned();
    os.push(suffix);
    PathBuf::from(os)
}

/// Path of the `variant` derivative beside `canonical`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::{derivative_path, Variant};
/// use std::path::Path;
///
/// let canonical = Path::new("data").join("uuid");
/// let preview = derivative_path(&canonical, Variant::Preview);
/// assert_eq!(preview, Path::new("data").join("uuid.preview.webp"));
/// ```
pub fn derivative_path(canonical: &Path, variant: Variant) -> PathBuf {
    with_suffix(canonical, variant.suffix())
}

/// Path of the retained original beside `canonical`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::original_path;
/// use std::path::Path;
///
/// let canonical = Path::new("data").join("uuid");
/// assert_eq!(original_path(&canonical), Path::new("data").join("uuid.orig"));
/// ```
pub fn original_path(canonical: &Path) -> PathBuf {
    with_suffix(canonical, ORIGINAL_SUFFIX)
}

/// Path of the server-derived grid-sheet image beside `canonical` (animated sources only,
/// written by `generate_grid_sheet` at commit/reconvert time — never regenerated lazily, so
/// a missing file is an anomaly the caller answers with its own refusal, never a re-derive).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::sheet_path;
/// use std::path::Path;
///
/// let canonical = Path::new("data").join("uuid");
/// assert_eq!(sheet_path(&canonical), Path::new("data").join("uuid.sheet.webp"));
/// ```
pub fn sheet_path(canonical: &Path) -> PathBuf {
    with_suffix(canonical, SHEET_SUFFIX)
}

/// Every artifact that can sit beside a canonical: the retained original, the two image
/// derivatives, the two audio derivatives, and the two grid-sheet siblings for an animated
/// source. The single statement of the sibling set — commit, replace, delete and export all
/// iterate this rather than re-spelling it.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::sibling_paths;
/// use std::path::Path;
///
/// let canonical = Path::new("data").join("uuid");
/// let siblings = sibling_paths(&canonical);
/// assert_eq!(siblings.len(), 7);
/// assert!(siblings[0].to_string_lossy().ends_with(".orig"));
/// ```
pub fn sibling_paths(canonical: &Path) -> [PathBuf; 7] {
    SIBLING_SUFFIXES.map(|suffix| with_suffix(canonical, suffix))
}

/// What `process_staged` decided about one upload.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::{audio::AudioContainers, process_staged, Processed};
/// use std::io::Cursor;
///
/// // A directory outside the repo tree — never written to source control.
/// let dir = tempfile::tempdir().unwrap();
/// let staged = dir.path().join("upload");
/// let mut png = Vec::new();
/// image::RgbaImage::new(2, 2)
///     .write_to(&mut Cursor::new(&mut png), image::ImageFormat::Png)
///     .unwrap();
/// std::fs::write(&staged, &png).unwrap();
/// // A real PNG decodes and re-encodes: `converted`/`content_type` come from the
/// // pipeline's own decision, not from a literal.
/// let trash = shadowcat::trash::Trash::new(
///     dir.path().join("trash"),
///     shadowcat::trash::TrashRetention::default(),
/// );
/// let processed: Processed = process_staged(
///     &staged,
///     "image/png",
///     png.len() as i64,
///     false,
///     AudioContainers::default(),
///     50 * 1024 * 1024,
///     &trash,
/// )
/// .unwrap();
/// assert!(processed.converted);
/// assert_eq!(processed.content_type, "image/webp");
/// ```
#[derive(Debug, Clone, PartialEq)]
pub struct Processed {
    /// MIME type of the canonical file now at the staged path.
    pub content_type: String,
    /// Size of the canonical file now at the staged path.
    pub byte_size: i64,
    /// Pipeline metadata to record on the row.
    pub meta: AssetMeta,
    /// Whether the canonical is a re-encode (`true`) or the arrived bytes (`false`).
    pub converted: bool,
}

/// How a decoded image is encoded to WebP.
#[derive(Debug, Clone, Copy)]
struct Encoding {
    /// `true` → `encode_lossless`, else `encode(quality)`.
    lossless: bool,
    /// Quality for the lossy branch.
    quality: f32,
}

/// Encode `img` as WebP bytes. The buffer is always RGBA8: libwebp needs a
/// packed 8-bit layout and `DynamicImage` may hold 16-bit or grayscale data.
fn encode_webp(img: &DynamicImage, enc: Encoding) -> io::Result<Vec<u8>> {
    let rgba = img.to_rgba8();
    let (w, h) = rgba.dimensions();
    let encoder = webp::Encoder::from_rgba(rgba.as_raw(), w, h);
    let mem = if enc.lossless {
        encoder.encode_lossless()
    } else {
        encoder.encode(enc.quality)
    };
    if mem.is_empty() {
        return Err(io::Error::other("libwebp produced no output"));
    }
    Ok(mem.to_vec())
}

/// Write `bytes` to `dest` through a sibling temp file + rename, so a reader
/// never observes a partially written derivative. A temp file left by a failed
/// rename moves into `trash`.
fn write_atomic(dest: &Path, bytes: &[u8], trash: &Trash) -> io::Result<()> {
    let tmp = with_suffix(dest, &format!(".{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, bytes)?;
    if let Err(e) = std::fs::rename(&tmp, dest) {
        let _ = trash.discard_sync(&tmp);
        return Err(e);
    }
    Ok(())
}

/// The refusal an uploader gets when a file the server made from the upload fails the check an
/// upload of its type gets.
pub(crate) const MADE_FILE_UNREADABLE: &str =
    "The server could not read back a file it made from this upload, so the upload was refused.";

/// The payload of the error of a made file that failed its read-back. A decoder's own
/// `InvalidData` error (a damaged frame of an upload) carries a different payload, so only this one
/// makes `is_unreadable` true.
#[derive(Debug)]
struct MadeFileUnreadable;

impl std::fmt::Display for MadeFileUnreadable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(MADE_FILE_UNREADABLE)
    }
}

impl std::error::Error for MadeFileUnreadable {}

/// The error of a made file that failed its read-back; `is_unreadable` recognises it.
fn unreadable(path: &Path, reason: &str) -> io::Error {
    tracing::info!(path = %path.display(), %reason, "a converted file failed its read-back");
    io::Error::new(io::ErrorKind::InvalidData, MadeFileUnreadable)
}

/// Whether `error` says a file the server made failed its read-back (the error `unreadable`
/// builds, which `write_derivatives` and the grid-sheet writer return for it), as opposed to a
/// failed write or an upload's own damage.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::is_unreadable;
///
/// assert!(!is_unreadable(&std::io::Error::other("disk full")));
/// assert!(!is_unreadable(&std::io::Error::from(std::io::ErrorKind::InvalidData)));
/// ```
pub fn is_unreadable(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|inner| inner.is::<MadeFileUnreadable>())
}

/// Reads the image at `path` back: `Ok` when it decodes in full under `decode_limits`, the same
/// check an image upload gets.
fn check_made_image(path: &Path) -> Result<(), String> {
    check_decodable(&std::fs::read(path).map_err(|e| e.to_string())?)
}

/// Writes every `(destination, bytes)` pair to a temporary file beside its destination, reads each
/// back with `check`, and only then renames them all into place, so a file that fails `check`
/// leaves nothing stored: the temporary files move into `trash` and the error is
/// `is_unreadable`.
fn write_checked(
    files: &[(PathBuf, Vec<u8>)],
    check: &dyn Fn(&Path) -> Result<(), String>,
    trash: &Trash,
) -> io::Result<()> {
    let mut staged: Vec<(PathBuf, &Path)> = Vec::new();
    let outcome = (|| {
        for (dest, bytes) in files {
            let tmp = with_suffix(dest, &format!(".{}.tmp", uuid::Uuid::new_v4()));
            staged.push((tmp.clone(), dest));
            std::fs::write(&tmp, bytes)?;
            check(&tmp).map_err(|reason| unreadable(dest, &reason))?;
        }
        staged
            .iter()
            .try_for_each(|(tmp, dest)| std::fs::rename(tmp, dest))
    })();
    if outcome.is_err() {
        for (tmp, _) in &staged {
            let _ = trash.discard_sync(tmp);
        }
    }
    outcome
}

/// Whether any pixel is not fully opaque — the `transparent` signal. A PNG
/// that merely CARRIES an all-opaque alpha channel is not transparent.
fn has_transparent_pixels(img: &DynamicImage) -> bool {
    if !img.color().has_alpha() {
        return false;
    }
    img.to_rgba8().pixels().any(|p| p[3] < u8::MAX)
}

/// `img` scaled to fit within `max_px` on its longest axis; never upscaled.
fn fit_within(img: &DynamicImage, max_px: u32) -> DynamicImage {
    if img.width() <= max_px && img.height() <= max_px {
        return img.clone();
    }
    // `thumbnail` keeps the aspect ratio inside the box (Triangle filter — a
    // preview does not warrant Lanczos cost).
    img.thumbnail(max_px, max_px)
}

/// Write both derivatives of `img` beside `canonical`. Lossless when the
/// source is transparent (alpha must survive), else lossy at
/// `DERIVATIVE_QUALITY`.
fn write_derivatives_of(
    img: &DynamicImage,
    canonical: &Path,
    transparent: bool,
    trash: &Trash,
) -> io::Result<()> {
    let enc = Encoding {
        lossless: transparent,
        quality: DERIVATIVE_QUALITY,
    };
    let mut files = Vec::new();
    for variant in [Variant::Thumb, Variant::Preview] {
        let scaled = fit_within(img, variant.max_px());
        files.push((
            derivative_path(canonical, variant),
            encode_webp(&scaled, enc)?,
        ));
    }
    write_checked(&files, &check_made_image, trash)
}

/// Regenerate both derivatives from the canonical file (the on-demand path
/// for a missing derivative). Fails when the canonical does not decode, and stores neither
/// derivative when one fails its read-back (`is_unreadable`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::write_derivatives;
/// use shadowcat::trash::{Trash, TrashRetention};
/// use std::path::{Path, PathBuf};
///
/// // A canonical that isn't on disk fails to decode rather than panicking.
/// let trash = Trash::new(PathBuf::from("trash"), TrashRetention::Disabled);
/// let err = write_derivatives(Path::new("no-such-canonical.webp"), &trash).unwrap_err();
/// assert_eq!(err.kind(), std::io::ErrorKind::NotFound);
/// ```
pub fn write_derivatives(canonical: &Path, trash: &Trash) -> io::Result<()> {
    let mut reader = ImageReader::open(canonical)?.with_guessed_format()?;
    reader.limits(decode_limits());
    let img = reader.decode().map_err(io::Error::other)?;
    let transparent = has_transparent_pixels(&img);
    write_derivatives_of(&img, canonical, transparent, trash)
}

/// Whether the file at `path` is a multi-frame animation for `content_type`.
/// Only GIF and WebP can animate; any decoder error reads as "not animated"
/// and is left for the full decode to report.
fn is_animated(path: &Path, content_type: &str) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let reader = BufReader::new(file);
    match content_type {
        // A raw codec starts with NO limits (`Limits::no_limits()`); the frame
        // iterator allocates a header-sized canvas before reading a pixel, so
        // the bound must be set here, on the probe, not only on `decode`. A
        // canvas over the bound reads as "not animated" and the later decode
        // refuses it for the same reason.
        "image/gif" => image::codecs::gif::GifDecoder::new(reader)
            .and_then(|mut d| d.set_limits(decode_limits()).map(|()| d))
            .map(|d| d.into_frames().take(2).count() > 1)
            .unwrap_or(false),
        "image/webp" => image::codecs::webp::WebPDecoder::new(reader)
            .map(|d| d.has_animation())
            .unwrap_or(false),
        _ => false,
    }
}

/// Decode every frame of an animated GIF/WebP at `path`, honoring the same decode limits
/// every other decode in this module runs under. Returns an empty vec for a content type
/// this module cannot decode as an animation (the caller only reaches this after
/// `is_animated` already confirmed one of the two supported types).
///
/// BOTH decoders PRE-COMPOSITE: the vendored `image` crate's GIF path inserts each sub-rect
/// frame at its left/top into a full logical-screen buffer and applies the frame's disposal
/// method before yielding, and its WebP path renders every frame at full canvas size — so
/// every yielded `Frame` carries a uniform full-canvas RGBA buffer (left/top always 0), and
/// no further offset/disposal handling is needed here. `generate_grid_sheet` still guards
/// against a non-uniform buffer size, so a future decoder that stops pre-compositing fails
/// closed rather than tiling garbage.
fn decode_animation_frames(path: &Path, content_type: &str) -> image::ImageResult<Vec<Frame>> {
    let reader = BufReader::new(std::fs::File::open(path)?);
    match content_type {
        "image/gif" => {
            let mut decoder = image::codecs::gif::GifDecoder::new(reader)?;
            decoder.set_limits(decode_limits())?;
            decoder.into_frames().collect_frames()
        }
        "image/webp" => {
            let mut decoder = image::codecs::webp::WebPDecoder::new(reader)?;
            decoder.set_limits(decode_limits())?;
            decoder.into_frames().collect_frames()
        }
        _ => Ok(Vec::new()),
    }
}

/// Server-derived grid-sheet geometry + per-frame timing, recorded on `AssetMeta.sheet` and
/// mirrored verbatim into the `.sheet.json` sidecar. `width`/`height` are the PER-FRAME pixel
/// dimensions after any downscale (never the full tiled sheet's dimensions) — the render
/// client already derives per-frame size by dividing the loaded sheet texture by
/// `cols`/`rows`, so this pair exists for tooling/documentation, not client consumption.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::SheetMeta;
///
/// let meta = SheetMeta { rows: 2, cols: 2, count: 3, frame_ms: vec![100, 100, 100], width: 8, height: 8 };
/// assert_eq!(meta.count, 3);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/")]
pub struct SheetMeta {
    /// Grid row count.
    pub rows: u32,
    /// Grid column count.
    pub cols: u32,
    /// Frame count (`<= rows*cols`; the tiling is near-square, so the last row/col may be
    /// partially empty).
    pub count: u32,
    /// Per-frame display duration in milliseconds, in playback order.
    pub frame_ms: Vec<u32>,
    /// Per-frame pixel width, after any uniform downscale.
    pub width: u32,
    /// Per-frame pixel height, after any uniform downscale.
    pub height: u32,
}

/// Tile every decoded frame of an animated GIF/WebP into a near-square `rows`×`cols` grid
/// (`cols = ceil(sqrt(count))`, `rows = ceil(count/cols)`), downscaling every frame UNIFORMLY
/// (never upscaling) when the full tiled sheet's longest side would exceed `SHEET_MAX_PX`,
/// and writes `<canonical>.sheet.webp` (always LOSSLESS — the sheet's transparency must
/// survive exactly, unlike the lossy-when-opaque derivative thumbnails) + `<canonical>.sheet.json`
/// (the same `SheetMeta` serialized, so a re-import can restore `AssetMeta.sheet` from the
/// sibling file alone, without re-decoding the source animation). Returns `Ok(None)` (no files
/// written) for fewer than 2 decoded frames — nothing to tile — and when a write fails, which
/// is no reason to refuse an upload. `Err` is a frame that did not decode, or a sheet that failed
/// its read-back (an `IoError` that `is_unreadable`), in which case no sheet file is stored.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::generate_grid_sheet;
/// use shadowcat::trash::{Trash, TrashRetention};
/// use std::path::{Path, PathBuf};
///
/// // A nonexistent file has no frames to decode; nothing is written.
/// let trash = Trash::new(PathBuf::from("trash"), TrashRetention::Disabled);
/// assert!(generate_grid_sheet(Path::new("no-such-file"), "image/gif", &trash).is_err());
/// ```
pub fn generate_grid_sheet(
    canonical: &Path,
    content_type: &str,
    trash: &Trash,
) -> image::ImageResult<Option<SheetMeta>> {
    let frames = decode_animation_frames(canonical, content_type)?;
    tile_frames(canonical, &frames, trash).map_err(image::ImageError::IoError)
}

/// Tiles `frames` and writes the sheet and its sidecar, as `generate_grid_sheet` describes.
/// An `Err` is only a sheet that failed its read-back; every other failure is `Ok(None)`.
fn tile_frames(canonical: &Path, frames: &[Frame], trash: &Trash) -> io::Result<Option<SheetMeta>> {
    if frames.len() < 2 {
        return Ok(None);
    }
    let count = frames.len() as u32;
    let cols = (f64::from(count)).sqrt().ceil() as u32;
    let rows = count.div_ceil(cols);
    let frame_ms: Vec<u32> = frames
        .iter()
        .map(|f| {
            let (numer, denom) = f.delay().numer_denom_ms();
            // A zero-delay frame plays at the browser-like floor, never at zero — an
            // unclamped 0 ms cell would freeze `computeVfxFrame`'s cumulative walk.
            numer.checked_div(denom).unwrap_or(0).max(MIN_FRAME_MS)
        })
        .collect();
    let (fw0, fh0) = frames[0].buffer().dimensions();
    if fw0 == 0 || fh0 == 0 {
        return Ok(None);
    }
    // Both supported decoders yield uniform full-canvas buffers (see
    // `decode_animation_frames`); if that ever stops holding, tiling differently-sized
    // frames would smear them across the grid — fail closed instead.
    if frames.iter().any(|f| f.buffer().dimensions() != (fw0, fh0)) {
        return Ok(None);
    }
    let sheet_w = fw0.saturating_mul(cols);
    let sheet_h = fh0.saturating_mul(rows);
    let longest = sheet_w.max(sheet_h);
    let scale = if longest > SHEET_MAX_PX {
        f64::from(SHEET_MAX_PX) / f64::from(longest)
    } else {
        1.0
    };
    // Floor, never round: a rounded-up per-frame size times cols/rows could push the tiled
    // sheet's longest side past SHEET_MAX_PX by half a frame.
    let fw = ((f64::from(fw0) * scale).floor() as u32).max(1);
    let fh = ((f64::from(fh0) * scale).floor() as u32).max(1);
    let mut canvas = image::RgbaImage::new(fw * cols, fh * rows);
    for (i, frame) in frames.iter().enumerate() {
        let img = DynamicImage::ImageRgba8(frame.buffer().clone());
        let scaled = if scale < 1.0 {
            img.resize_exact(fw, fh, FilterType::Triangle)
        } else {
            img
        };
        let i = i as u32;
        let col = i % cols;
        let row = i / cols;
        image::imageops::overlay(
            &mut canvas,
            &scaled.to_rgba8(),
            i64::from(col * fw),
            i64::from(row * fh),
        );
    }
    let Ok(sheet_bytes) = encode_webp(
        &DynamicImage::ImageRgba8(canvas),
        Encoding {
            lossless: true,
            quality: LOSSY_QUALITY,
        },
    ) else {
        return Ok(None);
    };
    let sheet = [(with_suffix(canonical, SHEET_SUFFIX), sheet_bytes)];
    if let Err(e) = write_checked(&sheet, &check_made_image, trash) {
        return if is_unreadable(&e) { Err(e) } else { Ok(None) };
    }
    let meta = SheetMeta {
        rows,
        cols,
        count,
        frame_ms,
        width: fw,
        height: fh,
    };
    let Ok(json_bytes) = serde_json::to_vec(&meta) else {
        return Ok(None);
    };
    if write_atomic(
        &with_suffix(canonical, SHEET_JSON_SUFFIX),
        &json_bytes,
        trash,
    )
    .is_err()
    {
        return Ok(None);
    }
    Ok(Some(meta))
}

/// Whether a converted canonical must be lossless: the source is transparent
/// (alpha survives only losslessly) or belongs to a lossless family, where a
/// lossy re-encode would degrade pixel art / line art.
fn wants_lossless(original_content_type: &str, transparent: bool) -> bool {
    transparent
        || matches!(
            original_content_type,
            "image/png" | "image/gif" | "image/bmp" | "image/tiff"
        )
}

/// The pass-through outcome: the arrived bytes stay the canonical, with the
/// metadata `decoded` (if any) provides and `note` as the reason.
fn pass_through(
    original_content_type: &str,
    original_byte_size: i64,
    decoded: Option<(&DynamicImage, bool)>,
    animated: bool,
    note: Option<String>,
) -> Processed {
    let mut meta = AssetMeta::unprocessed(original_content_type, original_byte_size);
    if let Some((img, transparent)) = decoded {
        meta.width = Some(img.width());
        meta.height = Some(img.height());
        meta.has_alpha = transparent;
    }
    meta.animated = animated;
    meta.conversion_note = note;
    Processed {
        content_type: original_content_type.to_string(),
        byte_size: original_byte_size,
        meta,
        converted: false,
    }
}

/// Process the upload staged at `staged` (BLOCKING). On return the canonical
/// bytes are at `staged` — rewritten in place when converted — the original
/// (when converted AND `retain_originals`) at `original_path(staged)`, and
/// both derivatives at `derivative_path(staged, _)` whenever the source
/// decoded at all.
///
/// An image file larger than `max_image_bytes` is refused before it is read, whatever its format.
///
/// Pass-through (canonical = the arrived bytes, `converted: false`) for: SVG, PDF, video and
/// JSON, an animation (never re-encoded), a static WebP (nothing to gain), an image over the
/// decode bound (it gets only a structure check, `oversize::check`), and an image whose WebP
/// encode failed. Audio keeps its canonical too and gains
/// Opus siblings. A file that is damaged or of an unknown type is `AssetError::Rejected`, with a
/// message for the uploader, and so is an upload whose converted canonical, thumbnail, preview or
/// grid sheet fails a read-back (`MADE_FILE_UNREADABLE`). The arrived bytes
/// of a converted upload whose original is not retained move into `trash`.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::{audio::AudioContainers, process_staged};
/// use shadowcat::data::asset::AssetError;
/// use shadowcat::trash::{Trash, TrashRetention};
/// use std::path::{Path, PathBuf};
///
/// // A missing staged file fails to open rather than panicking.
/// let trash = Trash::new(PathBuf::from("trash"), TrashRetention::Disabled);
/// let err = process_staged(Path::new("no-such-staged-upload"), "image/png", 0, true, AudioContainers::default(), 50 * 1024 * 1024, &trash)
///     .unwrap_err();
/// assert!(matches!(err, AssetError::Io(_)));
/// ```
pub fn process_staged(
    staged: &Path,
    original_content_type: &str,
    original_byte_size: i64,
    retain_originals: bool,
    audio_containers: audio::AudioContainers,
    max_image_bytes: u64,
    trash: &Trash,
) -> Result<Processed, AssetError> {
    let staged_bytes = std::fs::metadata(staged)?.len();
    // Checked before `identify`, which reads a whole JPEG into memory.
    if original_content_type.starts_with("image/") {
        refuse_over_image_limit(staged_bytes, max_image_bytes)?;
    }
    let identified = identify::identify(staged, original_content_type)?;
    let original_content_type = identified.as_str();
    if original_content_type.starts_with("audio/") {
        return audio::process_staged_audio(
            staged,
            original_content_type,
            original_byte_size,
            audio_containers,
        );
    }
    if !original_content_type.starts_with("image/") {
        return Ok(pass_through(
            original_content_type,
            original_byte_size,
            None,
            false,
            Some("not an image".into()),
        ));
    }
    refuse_over_image_limit(staged_bytes, max_image_bytes)?;
    if original_content_type == "image/svg+xml" {
        return Ok(pass_through(
            original_content_type,
            original_byte_size,
            None,
            false,
            Some("svg".into()),
        ));
    }
    let animated = is_animated(staged, original_content_type);
    // `decode` yields the first frame of an animation — enough for dimensions
    // and derivatives.
    let mut reader = ImageReader::open(staged)?.with_guessed_format()?;
    reader.limits(decode_limits());
    let format = reader.format();
    let img = match reader.decode() {
        Ok(img) => img,
        Err(e) => {
            let note = identify::over_decode_bound(e)?;
            oversize::check(staged, format)?;
            return Ok(pass_through(
                original_content_type,
                original_byte_size,
                None,
                false,
                Some(note),
            ));
        }
    };
    let transparent = has_transparent_pixels(&img);
    // Derivatives come from whatever decoded, converted or not; a derivative
    // failure is not a reason to reject the upload (regenerated on demand).
    if let Err(e) = write_derivatives_of(&img, staged, transparent, trash) {
        if is_unreadable(&e) {
            return Err(AssetError::Rejected(MADE_FILE_UNREADABLE.into()));
        }
        tracing::warn!(?e, path = %staged.display(), "derivative write failed");
    }
    if animated {
        let sheet = match generate_grid_sheet(staged, original_content_type, trash) {
            Ok(sheet) => sheet,
            Err(image::ImageError::IoError(e)) if is_unreadable(&e) => {
                return Err(AssetError::Rejected(MADE_FILE_UNREADABLE.into()));
            }
            Err(e) => {
                // Bound first: a disabled log level does not evaluate the macro's arguments.
                let note = identify::over_decode_bound(e)?;
                tracing::info!(note, "no sheet for animation");
                None
            }
        };
        let mut processed = pass_through(
            original_content_type,
            original_byte_size,
            Some((&img, transparent)),
            true,
            Some("animated".into()),
        );
        processed.meta.sheet = sheet;
        return Ok(processed);
    }
    if original_content_type == WEBP_CONTENT_TYPE {
        return Ok(pass_through(
            original_content_type,
            original_byte_size,
            Some((&img, transparent)),
            false,
            None,
        ));
    }

    let enc = Encoding {
        lossless: wants_lossless(original_content_type, transparent),
        quality: LOSSY_QUALITY,
    };
    let bytes = match encode_webp(&img, enc) {
        Ok(b) => b,
        Err(e) => {
            return Ok(pass_through(
                original_content_type,
                original_byte_size,
                Some((&img, transparent)),
                false,
                Some(format!("encode failed: {e}")),
            ));
        }
    };
    // Swap order: the converted bytes land in a sibling temp first, then the
    // arrived bytes move aside (or go), then the temp takes the canonical
    // name — at no point is the canonical path missing AND the original gone.
    let conv_tmp = with_suffix(staged, ".conv.tmp");
    std::fs::write(&conv_tmp, &bytes)?;
    if let Err(reason) = check_made_image(&conv_tmp) {
        let _ = unreadable(&conv_tmp, &reason);
        trash.discard_sync(&conv_tmp)?;
        return Err(AssetError::Rejected(MADE_FILE_UNREADABLE.into()));
    }
    if retain_originals {
        std::fs::rename(staged, original_path(staged))?;
    } else {
        trash.discard_sync(staged)?;
    }
    std::fs::rename(&conv_tmp, staged)?;

    Ok(Processed {
        content_type: WEBP_CONTENT_TYPE.to_string(),
        byte_size: bytes.len() as i64,
        meta: AssetMeta {
            width: Some(img.width()),
            height: Some(img.height()),
            has_alpha: transparent,
            animated: false,
            original_content_type: original_content_type.to_string(),
            original_byte_size,
            original_retained: retain_originals,
            conversion_note: None,
            duration_ms: None,
            sample_rate: None,
            loudness_gain_db: None,
            sheet: None,
        },
        converted: true,
    })
}

#[cfg(test)]
mod tests;
