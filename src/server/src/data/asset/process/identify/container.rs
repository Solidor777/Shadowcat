//! This module walks the structure of MP4/QuickTime and Matroska/WebM files.
//!
//! Both formats state the length of every part, so a file that was cut short has a part that
//! reaches past its end. The walk reads headers and the track list and does not look at codecs, so
//! it accepts a video in any codec.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// Matroska element ids (RFC 9559 section 5).
const EBML_HEADER: u64 = 0x1A45_DFA3;
/// The element that holds everything after the header.
const SEGMENT: u64 = 0x1853_8067;
/// A run of media blocks.
const CLUSTER: u64 = 0x1F43_B675;
/// The track list.
const TRACKS: u64 = 0x1654_AE6B;
/// One track of the list.
const TRACK_ENTRY: u64 = 0xAE;
/// A track's type, 1 for video and 2 for audio.
const TRACK_TYPE: u64 = 0x83;

/// The kinds of track a file holds.
#[derive(Debug, Default, PartialEq)]
pub(super) struct Tracks {
    /// Whether a video track exists.
    pub(super) video: bool,
    /// Whether an audio track exists.
    pub(super) audio: bool,
}

/// Reads up to `N` bytes at `at`; the bytes past the end of the file are zero.
fn read_at<const N: usize>(file: &mut File, at: u64) -> Result<[u8; N], String> {
    let mut buf = Vec::with_capacity(N);
    file.seek(SeekFrom::Start(at))
        .and_then(|_| file.take(N as u64).read_to_end(&mut buf))
        .map_err(|e| e.to_string())?;
    buf.resize(N, 0);
    Ok(std::array::from_fn(|i| buf[i]))
}

/// Reads the `len` bytes at `at`, which the caller has checked to lie inside the file.
fn read_part(file: &mut File, at: u64, len: u64) -> Result<Vec<u8>, String> {
    let mut buf = Vec::new();
    file.seek(SeekFrom::Start(at))
        .and_then(|_| file.take(len).read_to_end(&mut buf))
        .map_err(|e| e.to_string())?;
    Ok(buf)
}

/// Walks the top-level boxes of an MP4 or QuickTime file (ISO/IEC 14496-12 section 4.2) to the end
/// of the file and reads the track types from the handler boxes in `moov`.
pub(super) fn mp4_tracks(file: &mut File) -> Result<Tracks, String> {
    let end = file.metadata().map_err(|e| e.to_string())?.len();
    let mut tracks = None;
    let mut at = 0;
    while end - at >= 8 {
        let head: [u8; 16] = read_at(file, at)?;
        let short = u32::from_be_bytes([head[0], head[1], head[2], head[3]]);
        let (header, size) = match short {
            // The last box may leave its size open.
            0 => (8, end - at),
            1 => {
                let long: [u8; 8] = std::array::from_fn(|i| head[8 + i]);
                (16, u64::from_be_bytes(long))
            }
            n => (8, u64::from(n)),
        };
        if size < header || size > end - at {
            return Err("a box reaches past the end of the file".to_string());
        }
        if &head[4..8] == b"moov" {
            let moov = read_part(file, at + header, size - header)?;
            // A handler box holds its type, four bytes of flags, four reserved bytes and the kind.
            let has = |kind: &[u8]| {
                moov.windows(16)
                    .any(|w| &w[..4] == b"hdlr" && &w[12..] == kind)
            };
            tracks = Some(Tracks {
                video: has(b"vide"),
                audio: has(b"soun"),
            });
        }
        at += size;
    }
    tracks.ok_or_else(|| "no moov box".to_string())
}

/// One element header.
struct Element {
    /// The element id, marker bits included.
    id: u64,
    /// Length of the header.
    header: u64,
    /// Length of the content, `None` when the writer left it open.
    size: Option<u64>,
}

/// Parses the element header at the start of `bytes` (RFC 8794 section 4).
fn element(bytes: &[u8]) -> Result<Element, String> {
    let malformed = || "malformed element header".to_string();
    let first = *bytes.first().ok_or_else(malformed)?;
    let id_len = first.leading_zeros() as usize + 1;
    let size_first = *bytes.get(id_len).ok_or_else(malformed)?;
    let size_len = size_first.leading_zeros() as usize + 1;
    if id_len > 4 || size_len > 8 {
        return Err(malformed());
    }
    let number = |part: &[u8]| part.iter().fold(0u64, |n, b| n << 8 | u64::from(*b));
    let size_bytes = bytes.get(id_len..id_len + size_len).ok_or_else(malformed)?;
    // The length marker is the highest set bit; a size of all ones means unknown.
    let mask = (1u64 << (7 * size_len)) - 1;
    let size = number(size_bytes) & mask;
    Ok(Element {
        id: number(&bytes[..id_len]),
        header: (id_len + size_len) as u64,
        size: (size != mask).then_some(size),
    })
}

/// Walks a Matroska or WebM file to its end and reads the track types. A segment or a cluster of
/// unknown size, as a live recording writes, is walked element by element.
pub(super) fn matroska_tracks(file: &mut File) -> Result<Tracks, String> {
    let mut end = file.metadata().map_err(|e| e.to_string())?.len();
    let mut tracks = None;
    let mut at = 0;
    while at < end {
        let head: [u8; 12] = read_at(file, at)?;
        let Element { id, header, size } = element(&head)?;
        let content = at + header;
        match size {
            Some(size) if size > end.saturating_sub(content) => {
                return Err("an element reaches past the end of the file".to_string());
            }
            Some(size) if id == SEGMENT => {
                end = content + size;
                at = content;
            }
            Some(size) => {
                if id == TRACKS {
                    tracks = Some(track_types(&read_part(file, content, size)?)?);
                } else if at == 0 && id != EBML_HEADER {
                    return Err("no EBML header".to_string());
                }
                at = content + size;
            }
            // The elements of an open segment or cluster follow at the same level of the walk.
            None if id == SEGMENT || id == CLUSTER => at = content,
            None => return Err("an element has no size".to_string()),
        }
    }
    tracks.ok_or_else(|| "no track list".to_string())
}

/// The track types in the content of a track list.
fn track_types(list: &[u8]) -> Result<Tracks, String> {
    let mut tracks = Tracks::default();
    for (id, entry) in children(list)? {
        if id != TRACK_ENTRY {
            continue;
        }
        for (id, value) in children(entry)? {
            if id == TRACK_TYPE {
                tracks.video |= value == [1];
                tracks.audio |= value == [2];
            }
        }
    }
    Ok(tracks)
}

/// The child elements of `content`, as id and content.
fn children(content: &[u8]) -> Result<Vec<(u64, &[u8])>, String> {
    let mut found = Vec::new();
    let mut rest = content;
    while !rest.is_empty() {
        let Element { id, header, size } = element(rest)?;
        let start = header as usize;
        let value = size
            .and_then(|size| start.checked_add(usize::try_from(size).ok()?))
            .and_then(|end| rest.get(start..end))
            .ok_or_else(|| "a track element reaches past its parent".to_string())?;
        found.push((id, value));
        rest = &rest[start + value.len()..];
    }
    Ok(found)
}
