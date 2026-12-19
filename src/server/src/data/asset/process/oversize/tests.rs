use super::*;
use crate::data::asset::process::{process_staged, Processed, MAX_DECODE_AXIS_PX};
use crate::trash::{Trash, TrashRetention};
use image::codecs::gif::GifEncoder;
use image::codecs::tiff::TiffEncoder;
use image::ImageEncoder;
use image::{Frame, ImageFormat, RgbImage, RgbaImage};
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
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &trash,
    )
}

/// Asserts that `bytes`, labelled `label`, are stored as they arrive.
fn assert_accepted(bytes: &[u8], label: &str) {
    let dir = tempfile::tempdir().unwrap();
    let processed = process(dir.path(), bytes, label).unwrap();
    assert!(!processed.converted);
}

/// Asserts that `bytes`, labelled `label`, are refused as damaged by the structure check.
fn assert_refused(bytes: &[u8], label: &str) {
    let dir = tempfile::tempdir().unwrap();
    let result = process(dir.path(), bytes, label);
    assert!(
        matches!(&result, Err(AssetError::Rejected(m)) if m.contains("damaged")),
        "{result:?}"
    );
}

/// The first `bytes.len() - cut` bytes of `bytes`.
fn cut_off(bytes: &[u8], cut: usize) -> Vec<u8> {
    bytes[..bytes.len() - cut].to_vec()
}

/// A `width` x `height` image of pseudo-random pixels, so no coder shrinks it to a few bytes.
fn noisy(width: u32, height: u32) -> RgbImage {
    let mut state = 0x2545_F491u32;
    RgbImage::from_fn(width, height, |_, _| {
        let mut next = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        };
        image::Rgb([next(), next(), next()])
    })
}

/// `image` encoded as `format`.
fn encoded(image: &RgbImage, format: ImageFormat) -> Vec<u8> {
    let mut out = Cursor::new(Vec::new());
    image.write_to(&mut out, format).unwrap();
    out.into_inner()
}

/// A noisy image one pixel wider than the decode bound, encoded as `format`.
fn over_bound(format: ImageFormat) -> Vec<u8> {
    encoded(&noisy(MAX_DECODE_AXIS_PX + 1, 8), format)
}

/// A GIF one pixel wider than the decode bound, with two frames.
fn over_bound_gif() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder = GifEncoder::new(&mut out);
        for _ in 0..2 {
            let frame =
                RgbaImage::from_pixel(MAX_DECODE_AXIS_PX + 1, 8, image::Rgba([9, 9, 9, 255]));
            encoder.encode_frame(Frame::new(frame)).unwrap();
        }
    }
    out
}

/// A TIFF one pixel wider than the decode bound.
fn over_bound_tiff() -> Vec<u8> {
    let image = noisy(MAX_DECODE_AXIS_PX + 1, 8);
    let mut out = Cursor::new(Vec::new());
    TiffEncoder::new(&mut out)
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgb8,
        )
        .unwrap();
    out.into_inner()
}

/// A run-length compressed 8-bit BMP of `width` x 1 pixels: one run of `width` pixels (in runs of
/// 255 at most), the end-of-line code and, when `end` is set, the end-of-bitmap code.
fn rle_bmp(width: u32, end: bool) -> Vec<u8> {
    let mut data = Vec::new();
    let mut left = width;
    while left > 0 {
        let run = left.min(255);
        data.extend_from_slice(&[run as u8, 0]);
        left -= run;
    }
    data.extend_from_slice(&[0, 0]);
    if end {
        data.extend_from_slice(&[0, 1]);
    }
    let offset = 14 + 40 + 1024;
    let mut bmp = b"BM".to_vec();
    bmp.extend_from_slice(&(offset + data.len() as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&offset.to_le_bytes());
    bmp.extend_from_slice(&40u32.to_le_bytes());
    bmp.extend_from_slice(&width.to_le_bytes());
    bmp.extend_from_slice(&1u32.to_le_bytes());
    bmp.extend_from_slice(&1u16.to_le_bytes());
    bmp.extend_from_slice(&8u16.to_le_bytes());
    bmp.extend_from_slice(&1u32.to_le_bytes());
    bmp.extend_from_slice(&(data.len() as u32).to_le_bytes());
    bmp.extend_from_slice(&[0; 8]);
    bmp.extend_from_slice(&256u32.to_le_bytes());
    bmp.extend_from_slice(&[0; 4]);
    bmp.extend_from_slice(&vec![0; 1024]);
    bmp.extend_from_slice(&data);
    bmp
}

/// A WebP file made of one lossless image chunk that holds only the five bytes of its header, which
/// state `width` x `height` pixels (VP8L specification, "Header").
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

/// A WebP file made of an extended header that states an alpha channel, an alpha chunk of one byte
/// and a lossy image chunk of its ten header bytes, which state `width` x `height` pixels (RFC 6386
/// section 9.1).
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
    webp.extend_from_slice(&[1, 0]);
    webp.extend_from_slice(b"VP8 ");
    webp.extend_from_slice(&10u32.to_le_bytes());
    webp.extend_from_slice(&image);
    webp
}

/// A whole PNG over the bound is stored as it arrives.
#[test]
fn a_whole_png_over_the_bound_is_accepted() {
    assert_accepted(&over_bound(ImageFormat::Png), "image/png");
}

/// A PNG over the bound that is cut off before its end chunk is refused.
#[test]
fn a_cut_off_png_over_the_bound_is_refused() {
    assert_refused(&cut_off(&over_bound(ImageFormat::Png), 30), "image/png");
}

/// Damage inside the compressed data of a PNG over the bound is not detected: the check reads no
/// pixel and no checksum.
#[test]
fn damage_inside_the_picture_data_of_a_png_over_the_bound_is_accepted() {
    let mut png = over_bound(ImageFormat::Png);
    let middle = png.len() / 2;
    png[middle] ^= 0xFF;
    assert_accepted(&png, "image/png");
}

/// A whole GIF over the bound is stored as it arrives.
#[test]
fn a_whole_gif_over_the_bound_is_accepted() {
    assert_accepted(&over_bound_gif(), "image/gif");
}

/// A GIF over the bound that is cut off before its trailer is refused.
#[test]
fn a_cut_off_gif_over_the_bound_is_refused() {
    assert_refused(&cut_off(&over_bound_gif(), 1), "image/gif");
}

/// A whole baseline JPEG over the bound is stored as it arrives.
#[test]
fn a_whole_jpeg_over_the_bound_is_accepted() {
    assert_accepted(&over_bound(ImageFormat::Jpeg), "image/jpeg");
}

/// A whole progressive JPEG over the bound is stored as it arrives.
#[test]
fn a_whole_progressive_jpeg_over_the_bound_is_accepted() {
    assert_accepted(PROGRESSIVE, "image/jpeg");
}

/// A JPEG over the bound that is cut off before its end-of-image marker is refused.
#[test]
fn a_cut_off_jpeg_over_the_bound_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let result = process(dir.path(), &cut_off(PROGRESSIVE, 20), "image/jpeg");
    assert!(matches!(result, Err(AssetError::Rejected(_))), "{result:?}");
}

/// A whole TIFF over the bound is stored as it arrives.
#[test]
fn a_whole_tiff_over_the_bound_is_accepted() {
    assert_accepted(&over_bound_tiff(), "image/tiff");
}

/// A TIFF over the bound whose first strip states a byte count that reaches past the end of the file
/// is refused.
#[test]
fn a_tiff_over_the_bound_with_a_strip_past_the_end_of_the_file_is_refused() {
    let mut tiff = over_bound_tiff();
    let at = |bytes: &[u8], from: usize, size: usize| {
        let mut word = [0u8; 4];
        word[..size].copy_from_slice(&bytes[from..from + size]);
        u32::from_le_bytes(word) as usize
    };
    let directory = at(&tiff, 4, 4);
    let entries = at(&tiff, directory, 2);
    let entry = (0..entries)
        .map(|i| directory + 2 + i * 12)
        .find(|&e| at(&tiff, e, 2) == 279)
        .expect("strip byte counts entry");
    let count = at(&tiff, entry + 4, 4);
    // One count is stored in the entry itself, more are stored where the entry points.
    let first = if count == 1 {
        entry + 8
    } else {
        at(&tiff, entry + 8, 4)
    };
    let size = if at(&tiff, entry + 2, 2) == 3 { 2 } else { 4 };
    tiff[first..first + size].fill(0xFF);
    assert_refused(&tiff, "image/tiff");
}

/// A whole uncompressed BMP over the bound is stored as it arrives.
#[test]
fn a_whole_bmp_over_the_bound_is_accepted() {
    assert_accepted(&over_bound(ImageFormat::Bmp), "image/bmp");
}

/// An uncompressed BMP over the bound that is cut off inside its rows is refused.
#[test]
fn a_cut_off_bmp_over_the_bound_is_refused() {
    assert_refused(&cut_off(&over_bound(ImageFormat::Bmp), 100), "image/bmp");
}

/// A whole run-length BMP over the bound is stored as it arrives.
#[test]
fn a_whole_rle_bmp_over_the_bound_is_accepted() {
    assert_accepted(&rle_bmp(MAX_DECODE_AXIS_PX + 1, true), "image/bmp");
}

/// A run-length BMP over the bound with no end-of-bitmap code is refused.
#[test]
fn a_cut_off_rle_bmp_over_the_bound_is_refused() {
    assert_refused(&rle_bmp(MAX_DECODE_AXIS_PX + 1, false), "image/bmp");
}

/// A whole lossy WebP over the bound is stored as it arrives.
#[test]
fn a_whole_lossy_webp_over_the_bound_is_accepted() {
    assert_accepted(LOSSY, "image/webp");
}

/// A lossy WebP over the bound that is cut off is refused.
#[test]
fn a_cut_off_lossy_webp_over_the_bound_is_refused() {
    assert_refused(&cut_off(LOSSY, 1000), "image/webp");
}

/// A whole lossless WebP over the bound is stored as it arrives.
#[test]
fn a_whole_lossless_webp_over_the_bound_is_accepted() {
    assert_accepted(LOSSLESS, "image/webp");
}

/// A lossless WebP over the bound that is cut off is refused.
#[test]
fn a_cut_off_lossless_webp_over_the_bound_is_refused() {
    assert_refused(&cut_off(LOSSLESS, 1000), "image/webp");
}

/// A WebP over the bound whose RIFF size is smaller than the file (a chunk is lost from its end
/// without the size being updated the other way) is refused.
#[test]
fn a_lossless_webp_over_the_bound_with_a_wrong_riff_size_is_refused() {
    let mut webp = lossless_header_only(16_383, 16_383);
    webp.extend_from_slice(&[0, 0]);
    assert_refused(&webp, "image/webp");
}

/// A WebP over the bound made of headers alone, which state a size that no data fills, is stored:
/// the check is of structure and the chunks fit.
#[test]
fn a_lossless_webp_over_the_bound_that_is_well_formed_is_accepted() {
    assert_accepted(&lossless_header_only(16_383, 16_383), "image/webp");
}

/// A whole lossy WebP with an alpha channel over the bound is stored as it arrives.
#[test]
fn a_whole_lossy_webp_with_alpha_over_the_bound_is_accepted() {
    assert_accepted(&lossy_alpha_header_only(16_383, 16_383), "image/webp");
}

/// A whole animated WebP over the bound is stored as it arrives.
#[test]
fn a_whole_animated_webp_over_the_bound_is_accepted() {
    assert_accepted(ANIMATED, "image/webp");
}

/// An animated WebP over the bound that is cut off is refused.
#[test]
fn a_cut_off_animated_webp_over_the_bound_is_refused() {
    assert_refused(&cut_off(ANIMATED, 1000), "image/webp");
}

/// An animated WebP over the bound whose first frame states an inner chunk longer than the frame
/// is refused, though the RIFF size and the file length still agree.
#[test]
fn an_animated_webp_over_the_bound_with_an_overlong_frame_chunk_is_refused() {
    let mut webp = ANIMATED.to_vec();
    let frame = webp.windows(4).position(|w| w == b"ANMF").unwrap();
    let frame_size = u32::from_le_bytes(webp[frame + 4..frame + 8].try_into().unwrap()) as usize;
    // The inner chunk header follows the 16-byte frame header.
    let inner = frame + 8 + 16;
    let inner_size = u32::from_le_bytes(webp[inner + 4..inner + 8].try_into().unwrap());
    assert!(8 + inner_size as usize <= frame_size);
    webp[inner + 4..inner + 8].copy_from_slice(&(inner_size + 64).to_le_bytes());
    assert_refused(&webp, "image/webp");
}
