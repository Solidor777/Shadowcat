//! Tests of the upload check: each stored type is accepted whole and refused when cut short.

use std::path::PathBuf;

use super::*;

/// The committed clip the note-media browser test plays.
const CLIP: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../client/shell/e2e-fixtures/media/note-clip.webm"
));

/// A small PDF with a trailer.
const PDF: &[u8] =
    b"%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\nxref\n0 1\ntrailer<<>>\nstartxref\n41\n%%EOF\n";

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
    assert_eq!(check(PDF, any).unwrap(), "application/pdf");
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
    let cases: [(&[u8], &str); 9] = [
        (&PDF[..PDF.len() - 12], "PDF"),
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
