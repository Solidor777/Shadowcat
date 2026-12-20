//! This module decides what an uploaded file is from its bytes, and refuses a file that is damaged
//! or of a type the platform has no use for.
//!
//! Raster images and audio are checked by the pipelines that decode them. This module checks the
//! types that are stored as they arrive: SVG, PDF, video and JSON.

use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use crate::data::asset::AssetError;

mod container;

/// Bytes read from each end of a file to find its format markers.
const EDGE_BYTES: u64 = 1024;

/// The content type of the file at `staged` (BLOCKING), or `AssetError::Rejected`. `label` is the
/// type the upload sniff recorded. A raster image or audio label is returned as it is, because
/// decoding the file is the check (a JPEG is first checked to be whole). Every other file is
/// recognised here from its bytes, and so is an audio file in a container that may hold video.
pub(super) fn identify(staged: &Path, label: &str) -> Result<String, AssetError> {
    let mut file = File::open(staged)?;
    let mut head = Vec::new();
    (&mut file).take(EDGE_BYTES).read_to_end(&mut head)?;
    // HEIC and AVIF images share the MP4 file structure and differ by brand.
    let image_brand = matches!(
        head.get(8..12),
        Some(b"heic" | b"heix" | b"heif" | b"mif1" | b"msf1" | b"avif" | b"avis")
    );
    let mp4 = head.get(4..8) == Some(b"ftyp") && !image_brand;
    if mp4 || head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        return identify_media(&mut file, &head);
    }
    if head.starts_with(&[0xFF, 0xD8]) {
        check_jpeg(&std::fs::read(staged)?)?;
    }
    let is_svg = label == "image/svg+xml";
    if label.starts_with("audio/") || (label.starts_with("image/") && !is_svg) {
        return Ok(label.to_string());
    }
    if head.starts_with(b"%PDF-") {
        check_pdf(&mut file)?;
        return Ok("application/pdf".into());
    }
    let text = head.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&head);
    match text.iter().find(|b| !b.is_ascii_whitespace()) {
        Some(b'<') if label == "image/svg+xml" || head.windows(4).any(|w| w == b"<svg") => {
            check_svg(staged)?;
            Ok("image/svg+xml".into())
        }
        Some(b'{' | b'[') => {
            file.seek(SeekFrom::Start((head.len() - text.len()) as u64))?;
            serde_json::from_reader::<_, serde::de::IgnoredAny>(BufReader::new(file))
                .map_err(|e| damaged("JSON", e))?;
            Ok("application/json".into())
        }
        _ => Err(AssetError::Rejected(
            "This file type is not supported. Upload an image, audio, video, PDF or JSON file."
                .into(),
        )),
    }
}

/// The refusal for a file of a known type that does not read as one.
fn damaged(kind: &str, reason: impl std::fmt::Display) -> AssetError {
    tracing::info!(kind, %reason, "upload refused");
    AssetError::Rejected(format!("This {kind} file is damaged and cannot be read."))
}

/// Checks that a JPEG reaches its end-of-image marker. The decoder fills the missing part of a file
/// that was cut short with grey and reports no error, so the segments are walked here (ITU-T T.81
/// annex B): every marker segment states its length, and the scan data after one holds no marker
/// other than a restart.
pub(super) fn check_jpeg(bytes: &[u8]) -> Result<(), AssetError> {
    let mut at = 2;
    loop {
        match bytes.get(at..at + 2) {
            None => return Err(damaged_image("no JPEG end-of-image marker")),
            Some([0xFF, 0xD9]) => return Ok(()),
            // Scan data, a stuffed zero, a fill byte, or a marker that carries no length.
            Some([marker, code])
                if *marker != 0xFF || matches!(code, 0x00 | 0x01 | 0xD0..=0xD8 | 0xFF) =>
            {
                at += 1;
            }
            Some(_) => {
                let length = bytes
                    .get(at + 2..at + 4)
                    .map_or(0, |l| usize::from(u16::from_be_bytes([l[0], l[1]])));
                at += 2 + length;
            }
        }
    }
}

/// Largest a page's content may grow when decompressed while it is checked.
const MAX_PAGE_CONTENT_BYTES: usize = 64 * 1024 * 1024;

/// Memory the operation lists of one parse step may take at most: 256 MiB.
const OPERAND_MEMORY_BUDGET: usize = 256 * 1024 * 1024;

/// `lopdf::Object` slots the operator parse holds at most per 2 content bytes.
///
/// `lopdf` collects every operand of an operator into one `Vec<Object>` before it yields the
/// operation, and the content grammar (ISO 32000-1 section 7.8.2) states no limit on operands per
/// operator; Annex C states none on content streams. A `Vec` grows by doubling and holds the old
/// and the new buffer together, so a list of `n` operands takes up to 3 `n` slots. The costliest
/// content per byte is a run of empty arrays, `[][][]...`: each 2 bytes are one operand (3 slots of
/// the list) and one array whose list starts with room for 4 slots (`nom::multi::many0`), 7 in all.
/// A name `/` per byte costs 3 slots per byte, and arrays nested to the parser's depth limit
/// (`MAX_NESTING_DEPTH`) 4 per 2 bytes, both fewer.
const SLOTS_PER_TWO_CONTENT_BYTES: usize = 7;

/// Largest stretch of content the operator parse reads at once, so that it holds at most
/// `OPERAND_MEMORY_BUDGET` of `lopdf::Object` slots for any content (about 0.6 MB; an ordinary
/// operation is a few hundred bytes). The limit counts from the start of a parse step, not of an
/// operation, so an operation within about `PARSE_STEP_BYTES` of it, or two long operations in a row
/// that together pass it, can be refused as damaged too.
const MAX_PARSE_STEP_BYTES: usize = OPERAND_MEMORY_BUDGET * 2
    / (SLOTS_PER_TWO_CONTENT_BYTES * std::mem::size_of::<lopdf::Object>());

/// Size a parse step starts at before it grows to take in an operation that spans its end.
const PARSE_STEP_BYTES: usize = 64 * 1024;

/// Checks that a PDF reaches its end and that a PDF reader can open it and read every page. The
/// last bytes hold `startxref`, an offset inside the file and `%%EOF` (ISO 32000-1 section 7.5.5),
/// which a file that was cut short lacks. The document is then parsed, and the content streams of
/// every page are decompressed and parsed as operations to their end (section 7.8.2).
fn check_pdf(file: &mut File) -> Result<(), AssetError> {
    check_pdf_trailer(file)?;
    file.rewind()?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    let document = lopdf::Document::load_mem(&bytes).map_err(|e| damaged("PDF", e))?;
    let pages = document.get_pages();
    if pages.is_empty() {
        return Err(damaged("PDF", "no pages"));
    }
    for (number, page) in pages {
        let page_error = |reason: &dyn std::fmt::Display| {
            damaged("PDF", format!("page {number} cannot be read: {reason}"))
        };
        let mut content = Vec::new();
        for id in document.get_page_contents(page) {
            let stream = document
                .get_object(id)
                .and_then(lopdf::Object::as_stream)
                .map_err(|e| page_error(&e))?;
            let remaining = MAX_PAGE_CONTENT_BYTES.saturating_sub(content.len());
            let data = if matches!(stream.filters().as_deref(), Ok([b"FlateDecode" | b"Fl"])) {
                // lopdf returns what it could inflate of a damaged stream, so this inflates alone.
                let mut inflated = Vec::new();
                flate2::read::ZlibDecoder::new(stream.content.as_slice())
                    .take(remaining as u64 + 1)
                    .read_to_end(&mut inflated)
                    .map_err(|e| page_error(&e))?;
                if inflated.len() > remaining {
                    return Err(page_error(&"the content is too large"));
                }
                inflated
            } else if stream.is_compressed() {
                stream
                    .decompressed_content_with_limit(remaining)
                    .map_err(|e| page_error(&e))?
            } else {
                stream.content.clone()
            };
            content.extend_from_slice(&data);
            content.push(b'\n');
        }
        check_operations(&content).map_err(|e| page_error(&e))?;
    }
    Ok(())
}

/// Operator appended to a page's content while it is parsed, to show the parse reached the end.
const END_OPERATOR: &str = "ShadowcatEnd";

/// Checks that `content` parses as PDF operators (ISO 32000-1 section 7.8.2) to its last byte,
/// holding at most `MAX_PARSE_STEP_BYTES` of it at once.
///
/// The content is parsed in steps that each parse to their end with no operation cut. A step ends
/// after a line break, which also ends a comment (section 7.2.3), or, when no line break lies in
/// reach, after the white space that follows an operator outside any string, comment, array or
/// dictionary (`step_end`). A step that cuts a string, array, dictionary or operand list does not
/// parse, so it is grown until it does. A failed step is parsed again from its start, so each growth
/// is a quarter of the step (at least `PARSE_STEP_BYTES`), which keeps the parsed bytes linear in
/// the step instead of quadratic in its length. A step cannot pass `MAX_PARSE_STEP_BYTES`: the last
/// growth ends at the last end within it, and content that still does not parse is refused, so the
/// limit on one operation is approximate (see `MAX_PARSE_STEP_BYTES`).
fn check_operations(content: &[u8]) -> Result<(), String> {
    let mut start = 0;
    while start < content.len() {
        let limit = content.len().min(start + MAX_PARSE_STEP_BYTES);
        let mut tried = start;
        let mut target = content.len().min(start + PARSE_STEP_BYTES);
        loop {
            let Some(end) = step_end(content, start, tried, target, limit) else {
                return Err("an operation is too large to read".to_string());
            };
            if check_step(&content[start..end]) {
                start = end;
                break;
            }
            if end >= limit {
                return Err("the content does not parse as operators to its end".to_string());
            }
            tried = end;
            target = end + PARSE_STEP_BYTES.max((end - start) / 4);
        }
    }
    Ok(())
}

/// The end of the next parse step, which starts at `start`: just after the first line break at or
/// after `target`, or the end of the content when `limit` is the content's end and no break is
/// left. With no line break in reach, the first operator cut at or after `target` (see
/// `operator_cuts`). When `target` reaches `limit`, or neither lies in between, the later of the
/// last line break and the last operator cut between `tried` (the end of the step that failed) and
/// `limit`. `None` when no end is left within `limit`. Line breaks are preferred because they
/// need no scan of the step.
fn step_end(
    content: &[u8],
    start: usize,
    tried: usize,
    target: usize,
    limit: usize,
) -> Option<usize> {
    let is_break = |b: &u8| matches!(b, b'\n' | b'\r');
    let whole = limit == content.len();
    if target >= limit && whole {
        return Some(limit);
    }
    if target < limit {
        if let Some(offset) = content[target..limit].iter().position(is_break) {
            return Some(target + offset + 1);
        }
        if whole {
            return Some(limit);
        }
    }
    let (mut first, mut last) = (None, None);
    operator_cuts(content, start, limit, |cut| {
        if cut >= target && first.is_none() {
            first = Some(cut);
        }
        if cut > tried {
            last = Some(cut);
        }
    });
    if target < limit && first.is_some() {
        return first;
    }
    let last_break = content[tried..limit]
        .iter()
        .rposition(is_break)
        .map(|offset| tried + offset + 1);
    last_break.max(last)
}

/// Whether `byte` is PDF white space (ISO 32000-1 section 7.2.2).
fn is_pdf_space(byte: u8) -> bool {
    matches!(byte, 0 | 9 | 10 | 12 | 13 | 32)
}

/// Whether `byte` is a PDF delimiter (ISO 32000-1 section 7.2.2).
fn is_pdf_delimiter(byte: u8) -> bool {
    matches!(
        byte,
        b'(' | b')' | b'<' | b'>' | b'[' | b']' | b'{' | b'}' | b'/' | b'%'
    )
}

/// Whether a bare word of a content stream is an operator, not an operand: a number
/// (section 7.3.3) and `true`, `false` and `null` (sections 7.3.2 and 7.3.9) are operands.
fn is_operator(word: &[u8]) -> bool {
    let number = word
        .iter()
        .all(|b| b.is_ascii_digit() || matches!(b, b'+' | b'-' | b'.'));
    !number && !matches!(word, b"true" | b"false" | b"null")
}

/// The end of the data of an inline image whose `ID` operator ends just before `at`: just after
/// the `EI` that follows white space and precedes white space, a delimiter or `limit`. `limit`
/// when there is none (ISO 32000-1 section 8.9.7).
fn inline_image_end(content: &[u8], at: usize, limit: usize) -> usize {
    (at..limit.saturating_sub(2))
        .find(|&k| {
            is_pdf_space(content[k])
                && &content[k + 1..k + 3] == b"EI"
                && content
                    .get(k + 3)
                    .is_none_or(|&b| k + 3 >= limit || is_pdf_space(b) || is_pdf_delimiter(b))
        })
        .map_or(limit, |k| k + 3)
}

/// Calls `visit` with each position in `content[start..limit]` just after white space that follows
/// an operator, outside any comment, string, hex string, array or dictionary, in increasing order.
/// `start` is a position that is outside all of these. A step cut at such a position holds whole
/// operations, and no cut lies inside a comment: a comment runs from `%` to the end of the line
/// (section 7.2.3), so a cut inside it would leave the rest of the comment to be parsed as
/// operators. Strings (section 7.3.4.2) nest their parentheses and escape with a backslash; hex
/// strings (section 7.3.4.3) end at `>`; an inline image's data is skipped to its `EI`, and no cut
/// lies between `BI` and `EI`.
fn operator_cuts(content: &[u8], start: usize, limit: usize, mut visit: impl FnMut(usize)) {
    let mut i = start;
    let mut depth = 0usize;
    let mut after_operator = false;
    while i < limit {
        let byte = content[i];
        if is_pdf_space(byte) {
            i += 1;
            if after_operator && depth == 0 {
                visit(i);
            }
            continue;
        }
        match byte {
            b'%' => {
                i += content[i..limit]
                    .iter()
                    .position(|b| matches!(b, b'\n' | b'\r'))
                    .unwrap_or(limit - i);
                continue;
            }
            b'(' => {
                let mut nesting = 1;
                i += 1;
                while i < limit && nesting > 0 {
                    match content[i] {
                        b'\\' => i += 1,
                        b'(' => nesting += 1,
                        b')' => nesting -= 1,
                        _ => {}
                    }
                    i += 1;
                }
            }
            b'<' if content.get(i + 1) == Some(&b'<') => {
                depth += 1;
                i += 2;
            }
            b'<' => {
                i += content[i..limit]
                    .iter()
                    .position(|&b| b == b'>')
                    .map_or(limit - i, |offset| offset + 1);
            }
            b'>' if content.get(i + 1) == Some(&b'>') => {
                depth = depth.saturating_sub(1);
                i += 2;
            }
            b'[' => {
                depth += 1;
                i += 1;
            }
            b']' => {
                depth = depth.saturating_sub(1);
                i += 1;
            }
            b'/' => {
                i += 1;
                i += content[i..limit]
                    .iter()
                    .position(|&b| is_pdf_space(b) || is_pdf_delimiter(b))
                    .unwrap_or(limit - i);
            }
            b')' | b'>' | b'{' | b'}' => i += 1,
            _ => {
                let word_end = content[i..limit]
                    .iter()
                    .position(|&b| is_pdf_space(b) || is_pdf_delimiter(b))
                    .map_or(limit, |offset| i + offset);
                let word = &content[i..word_end];
                i = word_end;
                if word == b"ID" && depth == 0 {
                    i = inline_image_end(content, i, limit);
                    after_operator = true;
                } else {
                    after_operator = depth == 0 && word != b"BI" && is_operator(word);
                }
                continue;
            }
        }
        after_operator = false;
    }
}

/// Whether `step` parses as whole operations to its last byte, holding one operation at a time.
///
/// `lopdf` stops its operator parse at the first input it cannot read and reports no error for the
/// rest, so the end is proved by appending `END_OPERATOR`: it is reached, with no operands, only
/// when everything before it parsed. An unterminated string, a stray delimiter or operands with no
/// operator stop the parse short of it or give it operands.
fn check_step(step: &[u8]) -> bool {
    let mut marked = Vec::with_capacity(step.len() + END_OPERATOR.len() + 2);
    marked.extend_from_slice(step);
    marked.push(b'\n');
    marked.extend_from_slice(END_OPERATOR.as_bytes());
    marked.push(b'\n');
    let mut reached_end = false;
    for operation in lopdf::content::Content::decode_iter(&marked) {
        let Ok(operation) = operation else {
            return false;
        };
        reached_end = operation.operator == END_OPERATOR && operation.operands.is_empty();
    }
    reached_end
}

/// Checks that the last bytes of a PDF hold the end-of-file trailer.
fn check_pdf_trailer(file: &mut File) -> Result<(), AssetError> {
    let len = file.metadata()?.len();
    file.seek(SeekFrom::Start(len.saturating_sub(EDGE_BYTES)))?;
    let mut tail = Vec::new();
    file.read_to_end(&mut tail)?;
    let tail = String::from_utf8_lossy(&tail);
    let offset = tail
        .rsplit_once("%%EOF")
        .and_then(|(before, _)| before.rsplit_once("startxref"))
        .and_then(|(_, offset)| offset.trim().parse::<u64>().ok());
    match offset {
        Some(offset) if offset < len => Ok(()),
        _ => Err(damaged("PDF", "no end-of-file trailer")),
    }
}

/// Checks that the file is well-formed XML whose root element is `svg`.
fn check_svg(staged: &Path) -> Result<(), AssetError> {
    use quick_xml::events::Event;
    let not_svg = |reason: &dyn std::fmt::Display| damaged("SVG", reason);
    let bytes = std::fs::read(staged)?;
    // The markup characters are ASCII in every encoding an XML file can declare in ASCII, so text
    // in another encoding is checked with its other characters replaced.
    let text = String::from_utf8_lossy(&bytes);
    let replaced = matches!(text, std::borrow::Cow::Owned(_));
    let mut reader = quick_xml::Reader::from_str(&text);
    let mut depth = 0usize;
    let mut has_root = false;
    let mut other_encoding = false;
    loop {
        let event = reader.read_event().map_err(|e| not_svg(&e))?;
        match &event {
            Event::Decl(declaration) => {
                other_encoding = matches!(
                    declaration.encoding(),
                    Some(Ok(name)) if !name.eq_ignore_ascii_case("utf-8")
                );
            }
            Event::Start(tag) | Event::Empty(tag) => {
                if depth == 0 && (has_root || tag.local_name().as_ref() != "svg") {
                    return Err(not_svg(&"the root element is not a single svg"));
                }
                has_root = true;
                for attribute in tag.attributes() {
                    attribute.map_err(|e| not_svg(&e))?;
                }
                if matches!(event, Event::Start(_)) {
                    depth += 1;
                }
            }
            // The reader refuses an end tag that does not match the open element.
            Event::End(_) => depth -= 1,
            Event::Eof => break,
            _ => {}
        }
    }
    if replaced && !other_encoding {
        Err(not_svg(
            &"the text is not UTF-8 and declares no other encoding",
        ))
    } else if depth == 0 && has_root {
        Ok(())
    } else {
        Err(not_svg(&"the file ends before its root element does"))
    }
}

/// The type of a Matroska/WebM or MP4/QuickTime file (`head` is its first bytes): video when it
/// has a video track, else audio, which the audio pipeline then decodes.
fn identify_media(file: &mut File, head: &[u8]) -> Result<String, AssetError> {
    let (container, tracks) = if head.get(4..8) == Some(b"ftyp") {
        let quicktime = head.get(8..12) == Some(b"qt  ");
        let name = if quicktime { "quicktime" } else { "mp4" };
        (name, container::mp4_tracks(file))
    } else {
        // The EBML header names its document type, `webm` or `matroska`.
        let webm = head.windows(4).any(|w| w == b"webm");
        let name = if webm { "webm" } else { "x-matroska" };
        (name, container::matroska_tracks(file))
    };
    let refused = |reason: &str| damaged("video or audio", reason);
    let tracks = tracks.map_err(|e| refused(&e))?;
    if tracks.video {
        Ok(format!("video/{container}"))
    } else if tracks.audio {
        Ok(format!("audio/{container}"))
    } else {
        Err(refused("no video or audio track"))
    }
}

/// The refusal for a raster image that does not decode.
pub(super) fn damaged_image(reason: impl std::fmt::Display) -> AssetError {
    tracing::info!(%reason, "image upload refused");
    AssetError::Rejected("This image file is damaged or in a format that cannot be read.".into())
}

/// Maps a decoder error: `Ok` for an image over the decode bound, which may be sound and is
/// stored without a conversion, `Err` for a file that is damaged or cannot be read.
pub(super) fn over_decode_bound(error: image::ImageError) -> Result<String, AssetError> {
    match error {
        image::ImageError::Limits(e) => Ok(format!("decode failed: {e}")),
        image::ImageError::IoError(e)
            if e.kind() != io::ErrorKind::UnexpectedEof
                && e.kind() != io::ErrorKind::InvalidData
                && e.kind() != io::ErrorKind::Other =>
        {
            Err(AssetError::Io(e))
        }
        e => Err(damaged_image(e)),
    }
}

#[cfg(test)]
mod tests;
