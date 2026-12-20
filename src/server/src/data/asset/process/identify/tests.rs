//! Tests of the upload check: each stored type is accepted whole and refused when cut short.

use std::path::PathBuf;

use super::*;

/// The committed clip the note-media browser test plays.
const CLIP: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../client/shell/e2e-fixtures/media/note-clip.webm"
));

/// Real files made by ordinary tools: a three-page PDF, MP4 files with an H.264 and an AAC track
/// (whole, and fragmented), a Matroska file with a VP8 and a Vorbis track.
const PAGES: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/pages.pdf");
/// The MP4 file.
const MP4: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/clip.mp4");
/// The fragmented MP4 file.
const FRAGMENTED: &[u8] =
    include_bytes!("../../../../../tests/fixtures/uploads/clip-fragmented.mp4");
/// The Matroska file.
const MKV: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/clip.mkv");

/// A one-page PDF that a PDF reader opens.
fn pdf() -> Vec<u8> {
    shadowcat_test_support::pdf_over(vec![1; 1024])
}
/// Writes `bytes` to a file that lives as long as the returned directory.
fn staged(bytes: &[u8]) -> (tempfile::TempDir, PathBuf) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("upload");
    std::fs::write(&path, bytes).unwrap();
    (dir, path)
}

/// The identified type, or the refusal's message.
fn check(bytes: &[u8], label: &str) -> Result<String, String> {
    let (_dir, path) = staged(bytes);
    identify(&path, label).map_err(|e| match e {
        AssetError::Rejected(message) => message,
        other => panic!("not a refusal: {other:?}"),
    })
}

#[test]
fn the_bytes_name_the_type_whatever_the_label_says() {
    let any = "application/octet-stream";
    assert_eq!(check(&pdf(), any).unwrap(), "application/pdf");
    assert_eq!(check(CLIP, any).unwrap(), "video/webm");
    assert_eq!(check(b"{\"frames\":{}}", any).unwrap(), "application/json");
    assert_eq!(
        check(b"\xEF\xBB\xBF [1, 2]", "text/plain").unwrap(),
        "application/json"
    );
    let svg = b"<!-- a comment first --><svg xmlns=\"http://www.w3.org/2000/svg\"><g/></svg>";
    assert_eq!(check(svg, any).unwrap(), "image/svg+xml");
}

#[test]
fn an_svg_that_is_not_utf8_is_read_in_its_declared_encoding() {
    let svg = b"<?xml version=\"1.0\" encoding=\"ISO-8859-1\"?><svg><title>caf\xE9</title></svg>";
    assert_eq!(check(svg, "image/svg+xml").unwrap(), "image/svg+xml");
}

#[test]
fn a_damaged_file_of_a_known_type_is_refused_by_name() {
    let whole = pdf();
    let cases: [(&[u8], &str); 9] = [
        (&whole[..whole.len() - 12], "PDF"),
        (&CLIP[..CLIP.len() / 2], "video or audio"),
        (b"{\"frames\":", "JSON"),
        (b"[1] trailing", "JSON"),
        (b"<svg><g></svg>", "SVG"),
        (b"<svg><g>", "SVG"),
        (b"<html><svg/></html>", "SVG"),
        (b"<svg><title>caf\xE9</title></svg>", "SVG"),
        (b"\0\0\0\x18ftypisom\0\0\0\0isommp42", "video or audio"),
    ];
    for (bytes, kind) in cases {
        let message = check(bytes, "application/octet-stream").unwrap_err();
        assert!(
            message.starts_with(&format!("This {kind} file is damaged")),
            "{:?}: {message}",
            String::from_utf8_lossy(&bytes[..bytes.len().min(20)])
        );
    }
}

#[test]
fn an_unknown_or_empty_file_is_refused() {
    let avif = b"\0\0\0\x18ftypavif\0\0\0\0avifmif1";
    for bytes in [
        &b""[..],
        b"hello",
        b"<p>hello</p>",
        b"MZ\x90\0",
        &[0u8; 64],
        avif,
    ] {
        for label in ["application/octet-stream", "text/plain", "video/mp4"] {
            let message = check(bytes, label).unwrap_err();
            assert!(message.contains("not supported"), "{message}");
        }
    }
}

/// An element with a one-byte size, or with an open size when `open`.
fn element(id: &[u8], content: &[u8], open: bool) -> Vec<u8> {
    let size = if open {
        0xFF
    } else {
        0x80 | content.len() as u8
    };
    [id, &[size], content].concat()
}

/// A recording made live has a segment and clusters of unknown size. It is whole when its last
/// block is.
#[test]
fn a_live_recording_is_accepted_and_refused_when_cut_inside_a_block() {
    for (kind, name) in [(1, "video/webm"), (2, "audio/webm")] {
        let tracks = element(&[0xAE], &element(&[0x83], &[kind], false), false);
        let block = element(&[0xA3], &[0x81, 0, 0, 0x80, 1, 2, 3], false);
        let cluster = element(&[0x1F, 0x43, 0xB6, 0x75], &block, true);
        let segment = [
            element(&[0x16, 0x54, 0xAE, 0x6B], &tracks, false),
            cluster.clone(),
            cluster,
        ]
        .concat();
        let file = [
            element(
                &[0x1A, 0x45, 0xDF, 0xA3],
                &element(&[0x42, 0x82], b"webm", false),
                false,
            ),
            element(&[0x18, 0x53, 0x80, 0x67], &segment, true),
        ]
        .concat();
        assert_eq!(check(&file, "audio/webm").unwrap(), name);
        check(&file[..file.len() - 2], "audio/webm").unwrap_err();
    }
}

/// The codec of a video does not matter, and a file that was cut between its fragments' boxes is
/// refused.
#[test]
fn an_mp4_is_read_by_its_boxes() {
    let part = |kind: &[u8], content: &[u8]| {
        [&(content.len() as u32 + 8).to_be_bytes()[..], kind, content].concat()
    };
    for (handler, name) in [(b"vide", "video/mp4"), (b"soun", "audio/mp4")] {
        let hdlr = part(b"hdlr", &[&[0; 8][..], handler].concat());
        let file = [
            part(b"ftyp", b"isom\0\0\0\0"),
            part(b"moov", &hdlr),
            part(b"mdat", &[7; 32]),
        ]
        .concat();
        assert_eq!(check(&file, "video/mp4").unwrap(), name);
        check(&file[..file.len() - 1], "video/mp4").unwrap_err();
        check(&file[..20], "video/mp4").unwrap_err();
    }
}

/// A remote host may name the wrong image type, so the JPEG check follows the bytes.
#[test]
fn a_png_labelled_as_a_jpeg_is_not_checked_as_one() {
    assert_eq!(
        check(shadowcat_test_support::PNG_1X1, "image/jpeg").unwrap(),
        "image/jpeg"
    );
    assert!(check(b"\xFF\xD8\xFF\xE0\x00\x04ab", "image/png").is_err());
}

/// The offset of the first occurrence of `needle` in `bytes`.
fn find(bytes: &[u8], needle: &[u8]) -> usize {
    bytes
        .windows(needle.len())
        .position(|w| w == needle)
        .unwrap()
}

/// The refusal's message, which names a damaged file of the type.
fn refused(bytes: &[u8], kind: &str) {
    let message = check(bytes, "application/octet-stream").unwrap_err();
    assert!(
        message.starts_with(&format!("This {kind} file is damaged")),
        "{message}"
    );
}

#[test]
fn files_made_by_ordinary_tools_are_accepted() {
    let any = "application/octet-stream";
    assert_eq!(check(PAGES, any).unwrap(), "application/pdf");
    assert_eq!(check(MP4, any).unwrap(), "video/mp4");
    assert_eq!(check(FRAGMENTED, any).unwrap(), "video/mp4");
    assert_eq!(check(MKV, any).unwrap(), "video/x-matroska");
}

/// A PDF whose last bytes are whole and whose body is not is refused.
#[test]
fn a_pdf_that_cannot_be_read_page_by_page_is_refused() {
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Document, Object, Stream};
    // A stretch cut from the middle takes objects with it.
    let mut cut = PAGES.to_vec();
    cut.drain(PAGES.len() / 3..PAGES.len() / 3 + 400);
    refused(&cut, "PDF");
    // A page whose content stream is compressed and damaged.
    let build = |damage: bool| {
        let mut doc = Document::with_version("1.5");
        let pages = doc.new_object_id();
        let operations: Vec<Operation> = (0..200)
            .flat_map(|_| [Operation::new("q", vec![]), Operation::new("Q", vec![])])
            .collect();
        let content = Content { operations };
        let mut stream = Stream::new(dictionary! {}, content.encode().unwrap());
        stream.compress().unwrap();
        let mut compressed = stream.content.clone();
        if damage {
            compressed.fill(0xA5);
        }
        stream.content = compressed;
        let content = doc.add_object(stream);
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 10.into(), 10.into()],
        });
        doc.objects.insert(
            pages,
            Object::Dictionary(dictionary! {
                "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1,
            }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    };
    refused(&build(true), "PDF");
}

/// A one-page PDF whose content stream holds `content` as it is written, with no compression.
fn pdf_with_content(content: &[u8]) -> Vec<u8> {
    use lopdf::{dictionary, Document, Object, Stream};
    let mut doc = Document::with_version("1.5");
    let pages = doc.new_object_id();
    let content = doc.add_object(Stream::new(dictionary! {}, content.to_vec()));
    let page = doc.add_object(dictionary! {
        "Type" => "Page", "Parent" => pages, "Contents" => content,
        "MediaBox" => vec![0.into(), 0.into(), 10.into(), 10.into()],
    });
    doc.objects.insert(
        pages,
        Object::Dictionary(dictionary! {
            "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1,
        }),
    );
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).unwrap();
    out
}

/// A page whose content stream does not parse as operators to its end is refused, whether the
/// unreadable part is at the end or after readable operations, and a long page of whole operators
/// is accepted.
#[test]
fn a_page_content_that_does_not_parse_to_its_end_is_refused() {
    let any = "application/octet-stream";
    assert_eq!(
        check(&pdf_with_content(b"q\nQ\n"), any).unwrap(),
        "application/pdf"
    );
    let many = b"q\nQ\n".repeat(100_000);
    assert_eq!(
        check(&pdf_with_content(&many), any).unwrap(),
        "application/pdf"
    );
    refused(&pdf_with_content(b"q\nQ\n) trailing"), "PDF");
    refused(&pdf_with_content(b"q\nQ\n(unterminated"), "PDF");
    refused(&pdf_with_content(b"q\nQ\n5"), "PDF");
}

/// A page of operands with no operator until the end holds one operation of millions of operands,
/// which the parse would build in memory, so it is refused as damaged. The page is a few MB,
/// inflated. A page of the same size made of ordinary operations is read, and so is one operation
/// that spans several parse steps.
#[test]
fn a_page_with_millions_of_operands_in_one_operation_is_refused() {
    let any = "application/octet-stream";
    let mut operands = b"0 ".repeat(2 * 1024 * 1024);
    operands.extend_from_slice(b"q\n");
    refused(&pdf_with_content(&operands), "PDF");
    // The same size in ordinary operations is a page the check reads.
    let ordinary = b"1 0 0 1 72 720 cm\nq\nQ\n".repeat(200_000);
    assert!(ordinary.len() > 4 * 1024 * 1024);
    assert_eq!(
        check(&pdf_with_content(&ordinary), any).unwrap(),
        "application/pdf"
    );
    let mut text_array = b"[".to_vec();
    text_array.extend(b"(a)\n".repeat(30_000));
    text_array.extend_from_slice(b"] TJ\n");
    assert!(text_array.len() > super::PARSE_STEP_BYTES);
    assert_eq!(
        check(&pdf_with_content(&text_array), any).unwrap(),
        "application/pdf"
    );
}

/// A page whose one operation holds more operands than `OPERAND_MEMORY_BUDGET` can hold is
/// refused, for the content that costs the most memory per byte: a name (one operand per byte, 3
/// `lopdf::Object` slots at the doubling of the list) and an empty array (a 4-slot list and 3
/// slots of the outer list per 2 bytes). Each is one byte pair over the budget and under 2 MB.
#[test]
fn a_page_whose_operation_passes_the_operand_memory_budget_is_refused() {
    let slot = std::mem::size_of::<lopdf::Object>();
    let names = super::OPERAND_MEMORY_BUDGET / (3 * slot) + 1;
    let arrays = super::OPERAND_MEMORY_BUDGET * 2 / (7 * slot) + 2;
    assert!(names < 2 * 1024 * 1024 && arrays < 2 * 1024 * 1024);
    let mut run = b"/".repeat(names);
    run.extend_from_slice(b"\nq\n");
    refused(&pdf_with_content(&run), "PDF");
    let mut run = b"[]".repeat(arrays / 2);
    run.extend_from_slice(b"\nq\n");
    refused(&pdf_with_content(&run), "PDF");
}

/// One valid operation that spans many lines and is almost as long as a parse step is read: a step
/// that cuts it grows by a quarter of itself to a later line break until the operation fits.
#[test]
fn a_page_with_a_long_multi_line_operation_under_the_parse_step_is_read() {
    let mut text_array = b"[".to_vec();
    while text_array.len() < super::MAX_PARSE_STEP_BYTES - 16 * 1024 {
        text_array.extend(b"0 ".repeat(4095));
        text_array.push(b'\n');
    }
    text_array.extend_from_slice(b"] TJ\n");
    assert!(text_array.len() < super::MAX_PARSE_STEP_BYTES);
    // Operations after it put the step limit inside the content.
    text_array.extend(b"q\nQ\n".repeat(50_000));
    assert_eq!(
        check(&pdf_with_content(&text_array), "application/octet-stream").unwrap(),
        "application/pdf"
    );
}

/// A page of many MB of ordinary operations separated only by spaces, with no line break anywhere,
/// is read: a parse step ends after an operator and the space that follows it.
#[test]
fn a_page_of_space_separated_operations_with_no_line_break_is_read() {
    let ordinary = b"1 0 0 1 72 720 cm q Q ".repeat(200_000);
    assert!(ordinary.len() > 4 * 1024 * 1024);
    assert_eq!(
        check(&pdf_with_content(&ordinary), "application/octet-stream").unwrap(),
        "application/pdf"
    );
}

/// A space-separated page whose damage lies far past its first parse step is refused: every step
/// must parse to its end, so a stray delimiter in a late step fails that step.
#[test]
fn a_space_separated_page_with_damage_far_past_the_first_step_is_refused() {
    let mut page = b"q Q ".repeat(1_000_000);
    page.extend_from_slice(b") q Q ");
    page.extend(b"q Q ".repeat(1000));
    refused(&pdf_with_content(&page), "PDF");
    let mut unterminated = b"q Q ".repeat(1_000_000);
    unterminated.extend_from_slice(b"(never closed q Q");
    refused(&pdf_with_content(&unterminated), "PDF");
}

/// A comment is never cut at a space: a long comment of words and stray delimiters that runs past
/// the step limit of the step before it is read whole by the step that starts at it, instead of
/// being cut inside and its second half parsed as operators. The operations before it are
/// space-separated, so the step that reaches the comment has no line break to end at within its
/// limit and ends at the last space before the comment.
#[test]
fn a_long_comment_with_spaces_and_stray_delimiters_is_not_cut() {
    // Parse steps over `q ` operations start every `PARSE_STEP_BYTES`; the comment starts 40,000
    // bytes after the fourth start and ends 20,000 bytes before that step's limit.
    let comment_at = 4 * super::PARSE_STEP_BYTES + 40_000;
    let comment_len = super::MAX_PARSE_STEP_BYTES - 20_000;
    let mut page = b"q ".repeat(comment_at / 2);
    page.push(b'%');
    while page.len() < comment_at + comment_len {
        page.extend_from_slice(b" ) ] >> stray");
    }
    page.extend_from_slice(b"\nq Q\n");
    assert_eq!(
        check(&pdf_with_content(&page), "application/octet-stream").unwrap(),
        "application/pdf"
    );
    // A string with spaces and a percent sign is not a comment: the operations after it are read.
    let mut strings = b"(50% off) Tj ".repeat(200_000);
    strings.extend_from_slice(b"q Q ");
    assert_eq!(
        check(&pdf_with_content(&strings), "application/octet-stream").unwrap(),
        "application/pdf"
    );
}

/// The video check walks every box and element, so a length that is wrong anywhere in the file
/// refuses it, and so do bytes after the last one.
#[test]
fn a_video_with_a_wrong_length_anywhere_is_refused() {
    // A box inside `moov` that reaches past its parent.
    let mut inner = MP4.to_vec();
    let trak = find(MP4, b"trak") - 4;
    let size = u32::from_be_bytes(MP4[trak..trak + 4].try_into().unwrap()) + 4;
    inner[trak..trak + 4].copy_from_slice(&size.to_be_bytes());
    refused(&inner, "video or audio");
    // A box inside a `moof`.
    let mut fragment = FRAGMENTED.to_vec();
    let traf = find(FRAGMENTED, b"traf") - 4;
    let size = u32::from_be_bytes(FRAGMENTED[traf..traf + 4].try_into().unwrap()) + 4;
    fragment[traf..traf + 4].copy_from_slice(&size.to_be_bytes());
    refused(&fragment, "video or audio");
    // Bytes after the last box.
    refused(&[MP4, &[0; 5]].concat(), "video or audio");
    refused(&[MKV, &[0; 5]].concat(), "video or audio");
    // An element inside a cluster of known size that reaches past the cluster.
    let cluster = find(MKV, &[0x1F, 0x43, 0xB6, 0x75]);
    let mut shortened = MKV.to_vec();
    // The cluster's size is stated in 8 bytes (0x01 marker) or fewer; shrink its last byte.
    let size_at = cluster + 4;
    let width = shortened[size_at].leading_zeros() as usize + 1;
    shortened[size_at + width - 1] -= 3;
    refused(&shortened, "video or audio");
}
