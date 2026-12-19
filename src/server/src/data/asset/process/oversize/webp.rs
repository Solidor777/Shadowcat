//! This module checks the structure of a WebP that is over the decode bound.

use super::Walk;

/// Checks that the chunks of a WebP fill its RIFF container exactly (Microsoft and IBM, Multimedia
/// Programming Interface and Data Specifications 1.0, chapter 2; Google, WebP Container Specification):
/// the file is `RIFF`, a size that matches the file, and `WEBP`, then chunks that each state their size
/// and are padded to an even length. The first chunk is an image chunk (`VP8 `, `VP8L`) or the
/// extended header (`VP8X`). Every animation frame (`ANMF`) holds a 16-byte frame header and then
/// chunks that fill it the same way, so a frame whose inner chunk reaches past the frame is refused.
pub(super) fn check(walk: &mut Walk) -> Result<(), String> {
    let head = walk.take::<12>()?;
    let stated = u64::from(u32::from_le_bytes([head[4], head[5], head[6], head[7]]));
    if &head[..4] != b"RIFF" || &head[8..] != b"WEBP" || stated + 8 != walk.len {
        return Err("the RIFF header does not describe the file".to_string());
    }
    let mut first = true;
    while walk.left() > 0 {
        let (kind, size) = chunk_header(walk)?;
        if first && !matches!(&kind, b"VP8 " | b"VP8L" | b"VP8X") {
            return Err("the first chunk is not an image chunk".to_string());
        }
        first = false;
        let padded = size + size % 2;
        if padded > walk.left() {
            return Err("a chunk reaches past the end of the file".to_string());
        }
        if &kind == b"ANMF" {
            frame(walk, size)?;
        } else {
            walk.skip(padded)?;
        }
    }
    if first {
        return Err("the file holds no chunk".to_string());
    }
    Ok(())
}

/// Reads a chunk header: its four-character type and the size of its payload.
fn chunk_header(walk: &mut Walk) -> Result<([u8; 4], u64), String> {
    let head = walk.take::<8>()?;
    let size = u64::from(u32::from_le_bytes([head[4], head[5], head[6], head[7]]));
    Ok(([head[0], head[1], head[2], head[3]], size))
}

/// Walks the payload of an animation frame of `size` bytes: the 16-byte frame header (position, size,
/// duration and flags), then the chunks that make up its image, which must fill the rest. Every inner
/// chunk is padded to an even length, so a frame of odd `size` cannot be filled and is refused.
fn frame(walk: &mut Walk, size: u64) -> Result<(), String> {
    let mut left = size
        .checked_sub(16)
        .ok_or("an animation frame is shorter than its header")?;
    walk.skip(16)?;
    while left > 0 {
        let (_, inner) = chunk_header(walk)?;
        let padded = inner + inner % 2;
        left = left
            .checked_sub(8 + padded)
            .ok_or("a chunk reaches past the animation frame that holds it")?;
        walk.skip(padded)?;
    }
    Ok(())
}
