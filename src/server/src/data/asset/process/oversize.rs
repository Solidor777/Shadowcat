//! This module checks an image that is over the decode bound.
//!
//! `image` refuses such an image before it allocates a pixel buffer, so the file would otherwise be
//! stored unread. PNG, GIF and TIFF are decoded here a row, a strip or a tile at a time, a baseline
//! JPEG a band of rows at a time and a lossy WebP a frame at a time, and an uncompressed BMP is
//! checked against its header, so the memory one such check uses does not grow with the size of the
//! image; checks of different uploads run side by side.
//! A progressive or multi-scan JPEG, a lossless WebP and a lossy WebP with alpha cannot be decoded in
//! pieces: they are decoded whole, one whole-image decode at a time across the server, and refused
//! when the estimate of the whole decode (from the header) is over `MAX_WHOLE_DECODE_BYTES`. A TIFF
//! stored as one strip or tile over the bound, and an RLE-compressed BMP, cannot be decoded in
//! bounded memory and are refused.

mod jpeg;
mod webp;
mod whole;

#[cfg(test)]
mod tests;

use std::fs::File;
use std::io::{BufReader, Read, Seek};
use std::path::Path;

use image::codecs::bmp::BmpDecoder;
use image::ImageFormat;

use super::identify::damaged_image;
use super::MAX_DECODE_ALLOC_BYTES;
use crate::data::asset::AssetError;

/// The refusal for an image over the decode bound that cannot be checked at its size: `reason`
/// says why and `advice` what the uploader can do instead.
fn cannot_check(reason: impl std::fmt::Display, advice: &str) -> AssetError {
    tracing::info!(%reason, "image over the decode bound cannot be checked");
    AssetError::Rejected(format!(
        "This image is too large to check: {reason}. {advice}"
    ))
}

/// Decodes the whole image at `staged` (BLOCKING) in pieces, or whole when its format has no
/// piecewise decoder and its estimated memory fits `whole::MAX_WHOLE_DECODE_BYTES`. `AssetError::Rejected`
/// when it is damaged or cannot be checked at its size.
pub(super) fn check(staged: &Path, format: Option<ImageFormat>) -> Result<(), AssetError> {
    let file = File::open(staged)?;
    let refused = |e: &dyn std::fmt::Display| damaged_image(format!("over the decode bound: {e}"));
    match format {
        Some(ImageFormat::Png) => png(file).map_err(|e| refused(&e)),
        Some(ImageFormat::Gif) => gif(file).map_err(|e| refused(&e)),
        Some(ImageFormat::Tiff) => match tiff(file) {
            Err(tiff::TiffError::LimitsExceeded) => Err(cannot_check(
                "a TIFF image whose pixels are stored in one strip or tile of this size is not supported",
                "Re-save it in another format, such as PNG, and upload it again.",
            )),
            result => result.map_err(|e| refused(&e)),
        },
        Some(ImageFormat::Bmp) => match bmp(file) {
            Err(BmpRefusal::RunLength) => Err(cannot_check(
                "a run-length compressed BMP image of this size is not supported",
                "Re-save it as an uncompressed BMP, or in another format such as PNG, and upload it again.",
            )),
            Err(BmpRefusal::Damaged(e)) => Err(refused(&e)),
            Ok(()) => Ok(()),
        },
        Some(ImageFormat::WebP) => {
            riff(file.try_clone()?).map_err(|e| refused(&e))?;
            webp::check(file)
        }
        Some(ImageFormat::Jpeg) => jpeg::check(file),
        _ => Ok(()),
    }
}

/// Decodes every row of a PNG, of every pass when it is interlaced, and reads to its last chunk.
fn png(file: File) -> Result<(), png::DecodingError> {
    let mut reader = png::Decoder::new(BufReader::new(file)).read_info()?;
    while reader.next_row()?.is_some() {}
    reader.finish()
}

/// Decodes every row of every frame of a GIF, as palette indexes.
fn gif(file: File) -> Result<(), String> {
    let mut decoder = gif::DecodeOptions::new()
        .read_info(BufReader::new(file))
        .map_err(|e| e.to_string())?;
    let mut row = Vec::new();
    while let Some(frame) = decoder.next_frame_info().map_err(|e| e.to_string())? {
        let height = frame.height;
        row.resize(decoder.line_length(), 0);
        for _ in 0..height {
            if !decoder.fill_buffer(&mut row).map_err(|e| e.to_string())? {
                return Err("a frame ends before its last row".to_string());
            }
        }
    }
    Ok(())
}

/// Decodes every strip or tile of the first image of a TIFF.
fn tiff(file: File) -> tiff::TiffResult<()> {
    let mut limits = tiff::decoder::Limits::default();
    limits.decoding_buffer_size = MAX_DECODE_ALLOC_BYTES as usize;
    let mut decoder = tiff::decoder::Decoder::new(BufReader::new(file))?.with_limits(limits);
    let chunks = match decoder.get_chunk_type() {
        tiff::decoder::ChunkType::Strip => decoder.strip_count()?,
        tiff::decoder::ChunkType::Tile => decoder.tile_count()?,
    };
    for chunk in 0..chunks {
        decoder.read_chunk(chunk)?;
    }
    Ok(())
}

/// Checks an uncompressed BMP: the header must read, and the file must hold every row it states.
/// Uncompressed pixel rows carry no coding that can be damaged, so the check is arithmetic on the
/// header (Microsoft Windows bitmap file format): a row is padded to a multiple of 4 bytes, and the
/// pixel data starts at the offset in the file header. This reads no pixel, so the memory used does
/// not depend on the size the header states; the `image` BMP decoder can only decode a rectangle by
/// allocating the whole image. The compression field of the info header (offset 30) is 1 or 2 for
/// the RLE codings, which hold their rows as run-length codes that only a decode can check, so they
/// are refused (`BmpRefusal::RunLength`).
fn bmp(mut file: File) -> Result<(), BmpRefusal> {
    let damaged = |reason: String| BmpRefusal::Damaged(reason);
    BmpDecoder::new(BufReader::new(&file)).map_err(|e| damaged(e.to_string()))?;
    file.rewind().map_err(|e| damaged(e.to_string()))?;
    let len = file.metadata().map_err(|e| damaged(e.to_string()))?.len();
    let mut head = [0u8; 34];
    file.read_exact(&mut head)
        .map_err(|_| damaged("the file ends inside its header".to_string()))?;
    let u16_at = |at: usize| u64::from(u16::from_le_bytes([head[at], head[at + 1]]));
    let u32_at = |at: usize| {
        u64::from(u32::from_le_bytes([
            head[at],
            head[at + 1],
            head[at + 2],
            head[at + 3],
        ]))
    };
    let (width, height, bits) = match u32_at(14) {
        12 => (u16_at(18), u16_at(20), u16_at(24)),
        size if size >= 40 => {
            if matches!(u32_at(30), 1 | 2) {
                return Err(BmpRefusal::RunLength);
            }
            let signed = |at: usize| {
                i64::from(i32::from_le_bytes([
                    head[at],
                    head[at + 1],
                    head[at + 2],
                    head[at + 3],
                ]))
            };
            (
                signed(18).unsigned_abs(),
                signed(22).unsigned_abs(),
                u16_at(28),
            )
        }
        _ => return Err(damaged("the info header has an unknown size".to_string())),
    };
    let stride = (width * bits).div_ceil(32) * 4;
    if u32_at(10) + stride * height > len {
        return Err(damaged("the file ends before its last row".to_string()));
    }
    Ok(())
}

/// Why `bmp` refuses a file.
enum BmpRefusal {
    /// The file is not a whole BMP; the text says what is wrong.
    Damaged(String),
    /// The pixels are run-length coded, which cannot be checked without a decode.
    RunLength,
}

/// Checks that the chunks of a RIFF file (Microsoft and IBM, Multimedia Programming Interface and
/// Data Specifications 1.0, chapter 2) fill it exactly: each states its size and is padded to an
/// even length, and the file states the sum.
fn riff(mut file: File) -> Result<(), String> {
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut head = [0u8; 12];
    file.read_exact(&mut head).map_err(|e| e.to_string())?;
    let stated = u64::from(u32::from_le_bytes([head[4], head[5], head[6], head[7]]));
    if &head[..4] != b"RIFF" || &head[8..] != b"WEBP" || stated + 8 != len {
        return Err("the RIFF header does not describe the file".to_string());
    }
    let mut file = BufReader::new(file);
    let mut at = 12;
    while at < len {
        let mut chunk = [0u8; 8];
        file.read_exact(&mut chunk).map_err(|e| e.to_string())?;
        let size = u64::from(u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]));
        at += 8 + size + size % 2;
        if at > len {
            return Err("a chunk reaches past the end of the file".to_string());
        }
        file.seek_relative((size + size % 2) as i64)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
