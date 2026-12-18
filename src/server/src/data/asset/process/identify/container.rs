//! This module walks the structure of MP4/QuickTime and Matroska/WebM files.
//!
//! Both formats state the length of every part, so a file that was cut short has a part that
//! reaches past its end, and a damaged length leaves a gap or an overlap. The walk reads every
//! header from the start of the file to its end, requires the parts to fill the file and each parent
//! exactly, and reads the track list. It does not decode pictures or look at codecs, so it accepts a
//! video in any codec.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};

/// Matroska element ids (RFC 9559 section 5).
const EBML_HEADER: u64 = 0x1A45_DFA3;
/// The element that holds everything after the header.
const SEGMENT: u64 = 0x1853_8067;
/// A run of media blocks.
const CLUSTER: u64 = 0x1F43_B675;
/// A block with its extra data, inside a cluster.
const BLOCK_GROUP: u64 = 0xA0;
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

/// Depth of nested boxes or elements the walk follows; a deeper file is refused, which keeps the
/// recursion bounded.
const MAX_DEPTH: usize = 16;

/// MP4 boxes that hold nothing but other boxes (ISO/IEC 14496-12 sections 8.3 to 8.8 and 8.16).
const MP4_CONTAINERS: [&[u8; 4]; 8] = [
    b"trak", b"mdia", b"minf", b"stbl", b"edts", b"dinf", b"traf", b"mvex",
];

/// The header length and total size of the box at the start of `bytes` (ISO/IEC 14496-12 section
/// 4.2), which is `rest` bytes long counting the box. A size of zero stretches the box to the end.
fn mp4_box_size(bytes: &[u8], rest: u64) -> Result<(u64, u64), String> {
    let short = bytes.get(..8).ok_or("bytes at the end belong to no box")?;
    let (header, size) = match u32::from_be_bytes([short[0], short[1], short[2], short[3]]) {
        0 => (8, rest),
        1 => {
            let long = bytes
                .get(8..16)
                .ok_or("bytes at the end belong to no box")?;
            let long: [u8; 8] = std::array::from_fn(|i| long[i]);
            (16, u64::from_be_bytes(long))
        }
        n => (8, u64::from(n)),
    };
    if size < header || size > rest {
        return Err("a box reaches past the end of its parent".to_string());
    }
    Ok((header, size))
}

/// Checks that the boxes in `bytes` fill it exactly, and that so do the children of every box in
/// `MP4_CONTAINERS`.
fn check_boxes(mut bytes: &[u8], depth: usize) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err("boxes are nested too deeply".to_string());
    }
    while !bytes.is_empty() {
        let (header, size) = mp4_box_size(bytes, bytes.len() as u64)?;
        let (header, size) = (header as usize, size as usize);
        if MP4_CONTAINERS.iter().any(|kind| bytes[4..8] == kind[..]) {
            check_boxes(&bytes[header..size], depth + 1)?;
        }
        bytes = &bytes[size..];
    }
    Ok(())
}

/// Walks every top-level box of an MP4 or QuickTime file to the end of the file, so that the boxes
/// fill it exactly, and the boxes inside `moov` and each `moof` the same way. Reads the track types
/// from the handler boxes in `moov`.
pub(super) fn mp4_tracks(file: &mut File) -> Result<Tracks, String> {
    let end = file.metadata().map_err(|e| e.to_string())?.len();
    let mut tracks = None;
    let mut at = 0;
    while at < end {
        let head: [u8; 16] = read_at(file, at)?;
        let (header, size) = mp4_box_size(&head[..(end - at).min(16) as usize], end - at)?;
        let kind = &head[4..8];
        if kind == b"moov" || kind == b"moof" {
            let part = read_part(file, at + header, size - header)?;
            check_boxes(&part, 1)?;
            if kind == b"moov" {
                // A handler box holds its type, four bytes of flags, four reserved bytes and the kind.
                let has = |kind: &[u8]| {
                    part.windows(16)
                        .any(|w| &w[..4] == b"hdlr" && &w[12..] == kind)
                };
                tracks = Some(Tracks {
                    video: has(b"vide"),
                    audio: has(b"soun"),
                });
            }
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

/// Walks every element of a Matroska or WebM file, to the end of the file, so that the elements fill
/// it exactly and so do the children of each segment, cluster and block group. A segment or a
/// cluster of unknown size, as a live recording writes, is walked element by element. Reads the
/// track types.
pub(super) fn matroska_tracks(file: &mut File) -> Result<Tracks, String> {
    let end = file.metadata().map_err(|e| e.to_string())?.len();
    let mut tracks = None;
    walk(file, 0, end, 0, &mut tracks)?;
    tracks.ok_or_else(|| "no track list".to_string())
}

/// Walks the elements from `start` to `end`, descending into those that hold other elements.
fn walk(
    file: &mut File,
    start: u64,
    end: u64,
    depth: usize,
    tracks: &mut Option<Tracks>,
) -> Result<(), String> {
    if depth > MAX_DEPTH {
        return Err("elements are nested too deeply".to_string());
    }
    let mut at = start;
    while at < end {
        let head: [u8; 12] = read_at(file, at)?;
        let Element { id, header, size } = element(&head)?;
        let content = at + header;
        if content > end {
            return Err("an element reaches past the end of its parent".to_string());
        }
        if at == 0 && id != EBML_HEADER {
            return Err("no EBML header".to_string());
        }
        match size {
            Some(size) if size > end - content => {
                return Err("an element reaches past the end of its parent".to_string());
            }
            Some(size) => {
                match id {
                    SEGMENT | CLUSTER | BLOCK_GROUP => {
                        walk(file, content, content + size, depth + 1, tracks)?;
                    }
                    TRACKS => *tracks = Some(track_types(&read_part(file, content, size)?)?),
                    _ => {}
                }
                at = content + size;
            }
            // The elements of an open segment or cluster follow at the same level of the walk.
            None if id == SEGMENT || id == CLUSTER => at = content,
            None => return Err("an element has no size".to_string()),
        }
    }
    Ok(())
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
