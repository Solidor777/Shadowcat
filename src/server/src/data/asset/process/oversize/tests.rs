use super::*;
use crate::data::asset::process::{process_staged, Processed, MAX_DECODE_AXIS_PX};
use crate::trash::{Trash, TrashRetention};
use image::{ImageFormat, RgbImage};
use std::io::Cursor;
use std::path::{Path, PathBuf};

/// A lossy WebP of 16383 x 5600 pixels: no side is over the axis bound, but the decoder would hold
/// more than the allocation bound for it.
const LOSSY: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/lossy-over-bound.webp");
/// An animated lossy WebP on a canvas of 16383 x 5600 pixels: a full first frame and a small second
/// frame.
const ANIMATED: &[u8] =
    include_bytes!("../../../../../tests/fixtures/uploads/animated-lossy-over-bound.webp");
/// A lossless WebP of 8200 x 8200 pixels.
const LOSSLESS: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/over-bound.webp");
/// A progressive JPEG of 16385 x 8 pixels, one pixel wider than the decode bound.
const PROGRESSIVE: &[u8] =
    include_bytes!("../../../../../tests/fixtures/uploads/progressive-over-bound.jpg");

/// Stages `bytes` in `dir` and runs the upload pipeline on them as `label`.
fn process(dir: &Path, bytes: &[u8], label: &str) -> Result<Processed, AssetError> {
    let staged: PathBuf = dir.join(uuid::Uuid::new_v4().to_string());
    std::fs::write(&staged, bytes).unwrap();
    let trash = Trash::new(dir.join("trash"), TrashRetention::Disabled);
    process_staged(
        &staged,
        label,
        bytes.len() as i64,
        false,
        Default::default(),
        &trash,
    )
}

/// Whether `result` is a refusal whose message contains `text`.
fn refused_with(result: &Result<Processed, AssetError>, text: &str) -> bool {
    matches!(result, Err(AssetError::Rejected(message)) if message.contains(text))
}

/// A `width` x `height` baseline JPEG of pseudo-random pixels, so its entropy-coded data is long
/// and has no repeating structure.
fn noisy_jpeg(width: u32, height: u32) -> Vec<u8> {
    let mut state = 0x2545_F491u32;
    let img = RgbImage::from_fn(width, height, |_, _| {
        let mut next = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        };
        image::Rgb([next(), next(), next()])
    });
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Jpeg).unwrap();
    out.into_inner()
}

/// `jpeg` with its middle third removed: it still starts with its headers and ends with its
/// end-of-image marker, so a check of its marker segments passes it, but its scan holds too little
/// data for its rows.
fn jpeg_missing_its_middle(jpeg: &[u8]) -> Vec<u8> {
    let mut damaged = jpeg[..jpeg.len() / 3].to_vec();
    damaged.extend_from_slice(&jpeg[jpeg.len() * 2 / 3..]);
    damaged
}

/// The end of `webp` with `remove` bytes taken from the payload of its last image chunk, and the
/// sizes of that chunk, of the animation frame around it (when the file is animated) and of the
/// RIFF file all reduced to match. The container stays consistent, so only decoding the image data
/// shows the damage. `remove` is even, so the chunk keeps no padding byte.
fn webp_missing_its_end(webp: &[u8], remove: usize) -> Vec<u8> {
    assert!(remove.is_multiple_of(2));
    let tag_at = |tag: &[u8; 4]| webp.windows(4).rposition(|w| w == tag);
    let image = [b"VP8 ", b"VP8L"]
        .into_iter()
        .filter_map(tag_at)
        .max()
        .expect("an image chunk");
    let animation = tag_at(b"ANMF").filter(|&at| at < image);
    let mut out = webp[..webp.len() - remove].to_vec();
    let shrink = |out: &mut Vec<u8>, size_at: usize| {
        let size = u32::from_le_bytes(out[size_at..size_at + 4].try_into().unwrap());
        out[size_at..size_at + 4].copy_from_slice(&(size - remove as u32).to_le_bytes());
    };
    shrink(&mut out, image + 4);
    if let Some(at) = animation {
        shrink(&mut out, at + 4);
    }
    shrink(&mut out, 4);
    out
}

/// A WebP file made of one lossless image chunk that holds only the five bytes of its header, which
/// state `width` x `height` pixels (VP8L specification, "Header"). A decoder reads the size from
/// it and has no pixel to decode.
fn lossless_header_only(width: u32, height: u32) -> Vec<u8> {
    let bits = (width - 1) | ((height - 1) << 14);
    let mut chunk = vec![0x2F];
    chunk.extend_from_slice(&bits.to_le_bytes());
    // The odd chunk length takes a padding byte (RIFF).
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&(4u32 + 8 + 6).to_le_bytes());
    webp.extend_from_slice(b"WEBPVP8L");
    webp.extend_from_slice(&5u32.to_le_bytes());
    webp.extend_from_slice(&chunk);
    webp.push(0);
    webp
}

/// A damaged baseline JPEG over the bound, whose marker segments are intact, is refused.
#[test]
fn a_baseline_jpeg_over_the_bound_that_is_damaged_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let whole = noisy_jpeg(MAX_DECODE_AXIS_PX + 1, 16);
    let damaged = jpeg_missing_its_middle(&whole);
    assert!(process(dir.path(), &damaged, "image/jpeg").is_err());
}

/// A whole baseline JPEG over the bound is stored as it arrives.
#[test]
fn a_baseline_jpeg_over_the_bound_that_is_whole_is_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let whole = noisy_jpeg(MAX_DECODE_AXIS_PX + 1, 16);
    let processed = process(dir.path(), &whole, "image/jpeg").unwrap();
    assert!(!processed.converted);
}

/// A lossy WebP over the bound is decoded: a whole one is stored as it arrives and one whose
/// image data ends early is refused, though its container is consistent.
#[test]
fn a_lossy_webp_over_the_bound_is_decoded_in_full() {
    let dir = tempfile::tempdir().unwrap();
    let whole = process(dir.path(), LOSSY, "image/webp").unwrap();
    assert!(!whole.converted);
    let damaged = webp_missing_its_end(LOSSY, 60_000);
    assert!(process(dir.path(), &damaged, "image/webp").is_err());
}

/// The same for an animated lossy WebP: each frame is decoded.
#[test]
fn an_animated_lossy_webp_over_the_bound_is_decoded_in_full() {
    let dir = tempfile::tempdir().unwrap();
    let whole = process(dir.path(), ANIMATED, "image/webp").unwrap();
    assert!(!whole.converted);
    let damaged = webp_missing_its_end(ANIMATED, 20);
    assert!(process(dir.path(), &damaged, "image/webp").is_err());
}

/// A lossless WebP over the bound whose image data ends early is refused, though its container is
/// consistent.
#[test]
fn a_lossless_webp_over_the_bound_that_is_damaged_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let damaged = webp_missing_its_end(LOSSLESS, 1_000);
    assert!(process(dir.path(), &damaged, "image/webp").is_err());
}

/// A lossless WebP whose decode would need more than 1 GiB is refused before it is decoded. The
/// file is a header, so the test allocates nothing large.
#[test]
fn a_lossless_webp_that_needs_over_1_gib_is_refused_before_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let header = lossless_header_only(16_383, 16_383);
    let result = process(dir.path(), &header, "image/webp");
    assert!(refused_with(&result, "too large to check"), "{result:?}");
    assert!(refused_with(&result, "lossy WebP"), "{result:?}");
}

/// A JPEG with its frame marker, width and height replaced: a baseline JPEG that states a
/// progressive frame of that size.
fn restated_as_progressive(jpeg: &[u8], width: u16, height: u16) -> Vec<u8> {
    let sof = jpeg.windows(2).position(|w| w == [0xFF, 0xC0]).unwrap();
    let mut out = jpeg.to_vec();
    out[sof + 1] = 0xC2;
    out[sof + 5..sof + 7].copy_from_slice(&height.to_be_bytes());
    out[sof + 7..sof + 9].copy_from_slice(&width.to_be_bytes());
    out
}

/// A progressive JPEG whose coefficients would need more than 1 GiB is refused before it is
/// decoded. Only its headers are real, so the test allocates nothing large.
#[test]
fn a_progressive_jpeg_that_needs_over_1_gib_is_refused_before_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let header = restated_as_progressive(&noisy_jpeg(16, 16), 16_384, 16_384);
    let result = process(dir.path(), &header, "image/jpeg");
    assert!(refused_with(&result, "too large to check"), "{result:?}");
    assert!(refused_with(&result, "baseline"), "{result:?}");
}

/// A baseline JPEG restated as a multi-scan sequential frame of `width` x `height`: its first scan
/// is stated to hold one component of the three, so the decoder keeps every coefficient of the
/// image until the last scan.
fn restated_as_multi_scan(jpeg: &[u8], width: u16, height: u16) -> Vec<u8> {
    let mut out = restated_as_progressive(jpeg, width, height);
    let sof = out.windows(2).position(|w| w == [0xFF, 0xC2]).unwrap();
    out[sof + 1] = 0xC0;
    // The scan header (ITU-T T.81 B.2.3) is rewritten for one component so that its length stays
    // consistent with its component count.
    let sos = out.windows(2).position(|w| w == [0xFF, 0xDA]).unwrap();
    let old = usize::from(u16::from_be_bytes([out[sos + 2], out[sos + 3]]));
    out.splice(sos + 2..sos + 2 + old, [0, 8, 1, 1, 0, 0, 63, 0]);
    out
}

/// A progressive JPEG of 10000 x 10000 pixels with three components of the same size is refused
/// before it is decoded: its coefficients are 2-byte values, 0.56 GiB, and the decoder holds a
/// second copy of them while it reads a scan, 1.12 GiB. Only its headers are real, so the test
/// allocates nothing large.
#[test]
fn a_progressive_jpeg_whose_scan_copy_takes_it_over_1_gib_is_refused_before_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let header = restated_as_progressive(&noisy_jpeg(16, 16), 10_000, 10_000);
    let result = process(dir.path(), &header, "image/jpeg");
    assert!(refused_with(&result, "too large to check"), "{result:?}");
    assert!(refused_with(&result, "baseline"), "{result:?}");
}

/// A multi-scan sequential JPEG of 16385 x 8192 pixels (one pixel wider than the decode bound),
/// three components of the same size, is refused before it is decoded: the decoder holds its
/// coefficients as 4-byte values, 1.5 GiB, where 2-byte values would be 0.75 GiB. Only its headers
/// are real, so the test allocates nothing large.
#[test]
fn a_multi_scan_jpeg_that_needs_over_1_gib_is_refused_before_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let header = restated_as_multi_scan(&noisy_jpeg(16, 16), 16_385, 8_192);
    let result = process(dir.path(), &header, "image/jpeg");
    assert!(refused_with(&result, "too large to check"), "{result:?}");
    assert!(refused_with(&result, "baseline"), "{result:?}");
}

/// A WebP file made of an extended header that states an alpha channel, an alpha chunk of one byte
/// and a lossy image chunk of its ten header bytes, which state `width` x `height` pixels (RFC 6386
/// section 9.1). A decoder reads the size from it and has no pixel to decode.
fn lossy_alpha_header_only(width: u32, height: u32) -> Vec<u8> {
    let canvas = |side: u32| (side - 1).to_le_bytes();
    let mut vp8x = vec![0x10, 0, 0, 0];
    vp8x.extend_from_slice(&canvas(width)[..3]);
    vp8x.extend_from_slice(&canvas(height)[..3]);
    let mut image = vec![0x10, 0, 0, 0x9D, 0x01, 0x2A];
    image.extend_from_slice(&(width as u16).to_le_bytes());
    image.extend_from_slice(&(height as u16).to_le_bytes());
    let mut webp = b"RIFF".to_vec();
    webp.extend_from_slice(&(4u32 + 8 + 10 + 8 + 2 + 8 + 10).to_le_bytes());
    webp.extend_from_slice(b"WEBPVP8X");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.extend_from_slice(&vp8x);
    webp.extend_from_slice(b"ALPH");
    webp.extend_from_slice(&1u32.to_le_bytes());
    // The odd chunk length takes a padding byte (RIFF).
    webp.extend_from_slice(&[1, 0]);
    webp.extend_from_slice(b"VP8 ");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.extend_from_slice(&image);
    webp
}

/// A lossy WebP with an alpha channel of 16383 x 16383 pixels is refused before it is decoded: the
/// decoder holds the alpha channel as 32-bit values beside two byte planes, six bytes per pixel,
/// 1.5 GiB, where two bytes per pixel would be 0.5 GiB. The file is headers, so the test allocates
/// nothing large.
#[test]
fn a_lossy_webp_with_alpha_that_needs_over_1_gib_is_refused_before_decoding() {
    let dir = tempfile::tempdir().unwrap();
    let header = lossy_alpha_header_only(16_383, 16_383);
    let result = process(dir.path(), &header, "image/webp");
    assert!(refused_with(&result, "too large to check"), "{result:?}");
    assert!(refused_with(&result, "lossy WebP"), "{result:?}");
}

/// A whole progressive JPEG just over the bound is decoded, and the decode takes the turn that
/// keeps whole-image decodes to one at a time.
#[test]
fn a_progressive_jpeg_just_over_the_bound_is_decoded_whole_in_its_turn() {
    let dir = tempfile::tempdir().unwrap();
    let before = whole::ENTERED.with(std::cell::Cell::get);
    let processed = process(dir.path(), PROGRESSIVE, "image/jpeg").unwrap();
    assert!(!processed.converted);
    assert_eq!(whole::ENTERED.with(std::cell::Cell::get), before + 1);
}

/// A baseline JPEG is decoded in bands and never takes the turn of a whole-image decode.
#[test]
fn a_baseline_jpeg_does_not_take_a_whole_decode_turn() {
    let dir = tempfile::tempdir().unwrap();
    let before = whole::ENTERED.with(std::cell::Cell::get);
    process(
        dir.path(),
        &noisy_jpeg(MAX_DECODE_AXIS_PX + 1, 8),
        "image/jpeg",
    )
    .unwrap();
    assert_eq!(whole::ENTERED.with(std::cell::Cell::get), before);
}

/// A TIFF that stores its pixels in one strip over the allocation bound: 17000 x 17000 pixels of
/// one byte, in one strip, whose data is not in the file. Little-endian, one image file directory.
fn single_strip_tiff() -> Vec<u8> {
    let (width, height) = (17_000u32, 17_000u32);
    let entries: [(u16, u16, u32); 9] = [
        (256, 4, width),
        (257, 4, height),
        (258, 3, 8),
        (259, 3, 1),
        (262, 3, 1),
        (273, 4, 8 + 2 + 9 * 12 + 4),
        (277, 3, 1),
        (278, 4, height),
        (279, 4, width * height),
    ];
    let mut tiff = b"II".to_vec();
    tiff.extend_from_slice(&42u16.to_le_bytes());
    tiff.extend_from_slice(&8u32.to_le_bytes());
    tiff.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    for (tag, kind, value) in entries {
        tiff.extend_from_slice(&tag.to_le_bytes());
        tiff.extend_from_slice(&kind.to_le_bytes());
        tiff.extend_from_slice(&1u32.to_le_bytes());
        tiff.extend_from_slice(&value.to_le_bytes());
    }
    tiff.extend_from_slice(&0u32.to_le_bytes());
    tiff
}

/// A TIFF stored as one strip over the allocation bound is refused, with a message that names the
/// format and what to do.
#[test]
fn a_tiff_stored_as_one_strip_over_the_bound_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let result = process(dir.path(), &single_strip_tiff(), "image/tiff");
    assert!(refused_with(&result, "TIFF"), "{result:?}");
    assert!(refused_with(&result, "Re-save"), "{result:?}");
}

/// An 8-bit run-length compressed BMP one pixel wider than the decode bound: a 256-entry palette
/// and the codes for one row.
fn rle_bmp() -> Vec<u8> {
    let width = MAX_DECODE_AXIS_PX + 1;
    // One run of `width` pixels is split into runs of 255, then the end-of-line and end-of-bitmap
    // codes (Microsoft Windows bitmap file format, RLE8).
    let mut pixels = Vec::new();
    let mut left = width;
    while left > 0 {
        let run = left.min(255);
        pixels.extend_from_slice(&[run as u8, 7]);
        left -= run;
    }
    pixels.extend_from_slice(&[0, 0, 0, 1]);
    let offset = 14 + 40 + 1024;
    let mut bmp = vec![0u8; offset];
    bmp[..2].copy_from_slice(b"BM");
    bmp[2..6].copy_from_slice(&((offset + pixels.len()) as u32).to_le_bytes());
    bmp[10..14].copy_from_slice(&(offset as u32).to_le_bytes());
    bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
    bmp[18..22].copy_from_slice(&width.to_le_bytes());
    bmp[22..26].copy_from_slice(&1u32.to_le_bytes());
    bmp[26..28].copy_from_slice(&1u16.to_le_bytes());
    bmp[28..30].copy_from_slice(&8u16.to_le_bytes());
    bmp[30..34].copy_from_slice(&1u32.to_le_bytes());
    bmp[46..50].copy_from_slice(&256u32.to_le_bytes());
    bmp.extend_from_slice(&pixels);
    bmp
}

/// An RLE-compressed BMP over the decode bound is refused, with a message that names the format and
/// what to do.
#[test]
fn an_rle_bmp_over_the_bound_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let result = process(dir.path(), &rle_bmp(), "image/bmp");
    assert!(refused_with(&result, "BMP"), "{result:?}");
    assert!(refused_with(&result, "Re-save"), "{result:?}");
}
