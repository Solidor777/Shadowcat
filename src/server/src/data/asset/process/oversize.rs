//! This module checks the structure of an image that is over the decode bound.
//!
//! `image` refuses such an image before it allocates a pixel buffer, so the file would otherwise be
//! stored unread. The file is walked here without decoding a pixel: the header must be valid, every
//! chunk, segment, block, directory entry, strip, tile or frame must lie inside the file and be the
//! size it states, and the file must reach the end its format defines (the PNG `IEND` chunk, the GIF
//! trailer, a TIFF's strips and tiles, a BMP's last row, the RIFF size and every chunk of a WebP). A
//! file that is cut short, or states a length that does not fit, is refused as damaged. The memory
//! used is a few buffers whatever the size of the picture.
//!
//! A JPEG over the bound is not walked here: `identify::check_jpeg` has already walked every JPEG's
//! marker segments to its end-of-image marker, and the decoder read its frame header to find that it
//! was over the bound.
//!
//! Known gap: damage inside the compressed picture data of an image over the bound (a flipped bit in a
//! PNG or WebP stream, a damaged entropy-coded JPEG scan) is not detected, because no pixel is
//! decoded. Bytes after a PNG `IEND` chunk, a GIF trailer or a JPEG end-of-image marker are not read.

mod tiff;
mod webp;

#[cfg(test)]
mod tests;

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use image::codecs::bmp::BmpDecoder;
use image::ImageFormat;

use super::identify::damaged_image;
use crate::data::asset::AssetError;

/// Checks the structure of the image at `staged` (BLOCKING). `AssetError::Rejected` when it is cut
/// short or states a length that does not fit.
pub(super) fn check(staged: &Path, format: Option<ImageFormat>) -> Result<(), AssetError> {
    let outcome = match format {
        Some(ImageFormat::Png) => Walk::open(staged).and_then(|mut walk| png(&mut walk)),
        Some(ImageFormat::Gif) => Walk::open(staged).and_then(|mut walk| gif(&mut walk)),
        Some(ImageFormat::Tiff) => tiff::check(staged),
        Some(ImageFormat::Bmp) => bmp(staged),
        Some(ImageFormat::WebP) => Walk::open(staged).and_then(|mut walk| webp::check(&mut walk)),
        _ => Ok(()),
    };
    outcome.map_err(|reason| damaged_image(format!("over the decode bound: {reason}")))
}

/// A forward reader over a file that knows its length, so that a length stated by the file can be
/// checked against what is left before it is skipped.
struct Walk {
    /// The file, buffered.
    file: BufReader<File>,
    /// Bytes from the start of the file to the next byte read.
    at: u64,
    /// Length of the file in bytes.
    len: u64,
}

impl Walk {
    /// Opens the file at `path` and reads from its start.
    fn open(path: &Path) -> Result<Self, String> {
        Self::new(File::open(path).map_err(|e| e.to_string())?)
    }

    /// Reads `file` from its current position.
    fn new(mut file: File) -> Result<Self, String> {
        let at = file.stream_position().map_err(|e| e.to_string())?;
        let len = file.metadata().map_err(|e| e.to_string())?.len();
        Ok(Self {
            file: BufReader::new(file),
            at,
            len,
        })
    }

    /// Bytes from the next byte to the end of the file.
    fn left(&self) -> u64 {
        self.len.saturating_sub(self.at)
    }

    /// Reads the next `N` bytes.
    fn take<const N: usize>(&mut self) -> Result<[u8; N], String> {
        let mut bytes = [0u8; N];
        self.file
            .read_exact(&mut bytes)
            .map_err(|_| "the file ends inside its structure".to_string())?;
        self.at += N as u64;
        Ok(bytes)
    }

    /// Moves past the next `count` bytes; an error when fewer are left.
    fn skip(&mut self, count: u64) -> Result<(), String> {
        if count > self.left() {
            return Err("a length reaches past the end of the file".to_string());
        }
        let step = i64::try_from(count).map_err(|e| e.to_string())?;
        self.file.seek_relative(step).map_err(|e| e.to_string())?;
        self.at += count;
        Ok(())
    }
}

/// The eight bytes every PNG starts with (PNG specification, "PNG file signature").
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];

/// Walks the chunks of a PNG to its `IEND` chunk (PNG specification, "Chunk layout"): each is a
/// 4-byte length, a 4-byte type, that many data bytes and a 4-byte CRC, and the first is `IHDR`,
/// 13 bytes long. The CRCs are not checked: this check reads only chunk headers, so damage inside a
/// chunk's data is not detected.
fn png(walk: &mut Walk) -> Result<(), String> {
    if walk.take::<8>()? != PNG_SIGNATURE {
        return Err("the PNG signature is wrong".to_string());
    }
    let mut first = true;
    loop {
        let head = walk.take::<8>()?;
        let size = u64::from(u32::from_be_bytes([head[0], head[1], head[2], head[3]]));
        let kind = &head[4..];
        if first && (kind != b"IHDR" || size != 13) {
            return Err("the first PNG chunk is not a valid header".to_string());
        }
        first = false;
        walk.skip(size + 4)?;
        if kind == b"IEND" {
            return Ok(());
        }
    }
}

/// Walks the blocks of a GIF to its trailer (GIF89a specification, sections 17 to 24): the header, the
/// logical screen descriptor with its optional colour table, then extension blocks and image
/// descriptors, each made of length-prefixed sub-blocks that end in a zero length.
fn gif(walk: &mut Walk) -> Result<(), String> {
    let header = walk.take::<6>()?;
    if &header != b"GIF87a" && &header != b"GIF89a" {
        return Err("the GIF signature is wrong".to_string());
    }
    let screen = walk.take::<7>()?;
    skip_colour_table(walk, screen[4])?;
    loop {
        match walk.take::<1>()?[0] {
            0x3B => return Ok(()),
            0x21 => {
                walk.take::<1>()?;
                skip_sub_blocks(walk)?;
            }
            0x2C => {
                let descriptor = walk.take::<9>()?;
                skip_colour_table(walk, descriptor[8])?;
                walk.take::<1>()?;
                skip_sub_blocks(walk)?;
            }
            other => return Err(format!("an unknown GIF block starts with {other:#04x}")),
        }
    }
}

/// Skips the colour table a GIF descriptor announces in its `packed` byte: the top bit says it is
/// there and the low three bits give its size, 3 bytes for each of 2 to the power of that plus one
/// entries.
fn skip_colour_table(walk: &mut Walk, packed: u8) -> Result<(), String> {
    if packed & 0x80 != 0 {
        walk.skip(3 * (2u64 << (packed & 7)))?;
    }
    Ok(())
}

/// Skips GIF sub-blocks up to the zero-length block that ends them.
fn skip_sub_blocks(walk: &mut Walk) -> Result<(), String> {
    loop {
        let size = walk.take::<1>()?[0];
        if size == 0 {
            return Ok(());
        }
        walk.skip(u64::from(size))?;
    }
}

/// Checks a BMP (Microsoft Windows bitmap file format): the header must read, and the file must hold
/// the pixel data it states. The pixel rows of an uncompressed BMP carry no coding that can be
/// damaged, so the check is arithmetic on the header: a row is padded to a multiple of 4 bytes, and
/// the pixel data starts at the offset in the file header. The compression field of the info header
/// (offset 30) is 1 or 2 for the run-length codings, which are walked by `rle`. This reads no pixel,
/// so the memory used does not depend on the size the header states.
fn bmp(staged: &Path) -> Result<(), String> {
    let mut file = File::open(staged).map_err(|e| e.to_string())?;
    BmpDecoder::new(BufReader::new(&file)).map_err(|e| e.to_string())?;
    file.rewind().map_err(|e| e.to_string())?;
    let len = file.metadata().map_err(|e| e.to_string())?.len();
    let mut head = [0u8; 34];
    file.read_exact(&mut head)
        .map_err(|_| "the file ends inside its header".to_string())?;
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
                return rle(file, u32_at(10), u32_at(30) == 2);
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
        _ => return Err("the info header has an unknown size".to_string()),
    };
    let stride = (width * bits).div_ceil(32) * 4;
    if u32_at(10) + stride * height > len {
        return Err("the file ends before its last row".to_string());
    }
    Ok(())
}

/// Walks the codes of a run-length compressed BMP from `offset`, where its pixel data starts, to the
/// end-of-bitmap code (Microsoft Windows bitmap file format, RLE8 and RLE4). A code is a pair of
/// bytes: a nonzero count and a value, or a zero and an escape (0 end of line, 1 end of bitmap, 2 a
/// move of two more bytes, 3 or more an absolute run of that many pixels padded to an even number of
/// bytes). The pixels themselves are not decoded.
fn rle(mut file: File, offset: u64, four_bit: bool) -> Result<(), String> {
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut walk = Walk::new(file)?;
    loop {
        let [count, value] = walk.take::<2>()?;
        if count != 0 {
            continue;
        }
        match value {
            0 => {}
            1 => return Ok(()),
            2 => walk.skip(2)?,
            pixels => {
                let bytes = if four_bit {
                    u64::from(pixels).div_ceil(2)
                } else {
                    u64::from(pixels)
                };
                walk.skip(bytes + bytes % 2)?;
            }
        }
    }
}
