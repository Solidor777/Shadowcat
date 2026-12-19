use super::*;
use image::{ImageFormat, RgbImage, RgbaImage};
use std::io::Cursor;

/// A `w`×`h` RGBA PNG with one fully transparent pixel at (0, 0).
fn png_rgba(w: u32, h: u32) -> Vec<u8> {
    let img = RgbaImage::from_fn(w, h, |x, y| {
        if x == 0 && y == 0 {
            image::Rgba([0, 0, 0, 0])
        } else {
            image::Rgba([200, 30, 30, 255])
        }
    });
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).unwrap();
    out.into_inner()
}

/// A `w`×`h` opaque JPEG with a smooth gradient (compresses predictably).
fn jpeg_rgb(w: u32, h: u32) -> Vec<u8> {
    let img = RgbImage::from_fn(w, h, |x, y| {
        image::Rgb([(x % 256) as u8, (y % 256) as u8, 90])
    });
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Jpeg).unwrap();
    out.into_inner()
}

/// A two-frame 8×8 GIF.
fn gif_two_frames() -> Vec<u8> {
    use image::codecs::gif::GifEncoder;
    use image::{Delay, Frame};
    let mut out = Cursor::new(Vec::new());
    {
        let mut enc = GifEncoder::new(&mut out);
        let frames = [image::Rgba([255, 0, 0, 255]), image::Rgba([0, 0, 255, 255])]
            .into_iter()
            .map(|px| {
                Frame::from_parts(
                    RgbaImage::from_pixel(8, 8, px),
                    0,
                    0,
                    Delay::from_numer_denom_ms(100, 1),
                )
            });
        enc.encode_frames(frames).unwrap();
    }
    out.into_inner()
}

/// Stage `bytes` as `<dir>/<uuid>` and return the path.
fn stage(dir: &Path, bytes: &[u8]) -> PathBuf {
    let p = dir.join(uuid::Uuid::new_v4().to_string());
    std::fs::write(&p, bytes).unwrap();
    p
}

/// Decode a WebP derivative and return `(width, height)`; panics if not WebP.
fn webp_dims(path: &Path) -> (u32, u32) {
    let reader = ImageReader::open(path)
        .unwrap()
        .with_guessed_format()
        .unwrap();
    assert_eq!(
        reader.format(),
        Some(ImageFormat::WebP),
        "{}",
        path.display()
    );
    let img = reader.decode().unwrap();
    (img.width(), img.height())
}

#[test]
fn png_with_alpha_converts_lossless_and_retains_original() {
    let dir = tempfile::tempdir().unwrap();
    let input = png_rgba(300, 200);
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/png",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();

    assert_eq!(p.content_type, "image/webp");
    assert!(p.converted);
    assert!(p.meta.has_alpha);
    assert!(!p.meta.animated);
    assert_eq!((p.meta.width, p.meta.height), (Some(300), Some(200)));
    assert_eq!(p.meta.original_content_type, "image/png");
    assert_eq!(p.meta.original_byte_size, input.len() as i64);
    assert!(p.meta.original_retained);
    assert_eq!(p.meta.conversion_note, None);
    assert_eq!(
        p.byte_size,
        std::fs::metadata(&staged).unwrap().len() as i64
    );

    // The original is preserved byte-for-byte; the canonical is now WebP and
    // still transparent at (0, 0) — i.e. losslessly encoded with alpha.
    assert_eq!(std::fs::read(original_path(&staged)).unwrap(), input);
    let canonical = ImageReader::open(&staged)
        .unwrap()
        .with_guessed_format()
        .unwrap();
    assert_eq!(canonical.format(), Some(ImageFormat::WebP));
    let rgba = canonical.decode().unwrap().to_rgba8();
    assert_eq!(rgba.get_pixel(0, 0)[3], 0);
    assert_eq!(rgba.get_pixel(5, 5).0, [200, 30, 30, 255]);

    // Derivatives fit their boxes and keep the 3:2 aspect ratio.
    assert_eq!(
        webp_dims(&derivative_path(&staged, Variant::Thumb)),
        (128, 85)
    );
    assert_eq!(
        webp_dims(&derivative_path(&staged, Variant::Preview)),
        (300, 200)
    );
}

#[test]
fn jpeg_converts_lossy_without_alpha() {
    let dir = tempfile::tempdir().unwrap();
    let input = jpeg_rgb(600, 400);
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/jpeg",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert_eq!(p.content_type, "image/webp");
    assert!(p.converted);
    assert!(!p.meta.has_alpha);
    assert_eq!((p.meta.width, p.meta.height), (Some(600), Some(400)));
    assert!(original_path(&staged).exists());
    assert_eq!(
        webp_dims(&derivative_path(&staged, Variant::Preview)),
        (512, 341)
    );
}

#[test]
fn retain_false_writes_no_orig() {
    let dir = tempfile::tempdir().unwrap();
    let input = png_rgba(16, 16);
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/png",
        input.len() as i64,
        false,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert!(p.converted);
    assert!(!p.meta.original_retained);
    assert!(!original_path(&staged).exists());
    assert!(staged.exists());
    // Square source → square derivatives; a 16px source is never upscaled.
    assert_eq!(
        webp_dims(&derivative_path(&staged, Variant::Thumb)),
        (16, 16)
    );
}

#[test]
fn animated_gif_is_passthrough_with_note() {
    let dir = tempfile::tempdir().unwrap();
    let input = gif_two_frames();
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/gif",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert_eq!(p.content_type, "image/gif");
    assert!(!p.converted);
    assert!(p.meta.animated);
    assert_eq!(p.meta.conversion_note.as_deref(), Some("animated"));
    assert!(!p.meta.original_retained);
    assert_eq!((p.meta.width, p.meta.height), (Some(8), Some(8)));
    // Bytes untouched, no .orig, derivatives from frame 0.
    assert_eq!(std::fs::read(&staged).unwrap(), input);
    assert!(!original_path(&staged).exists());
    assert_eq!(webp_dims(&derivative_path(&staged, Variant::Thumb)), (8, 8));
}

#[test]
fn static_webp_is_passthrough_without_note() {
    let dir = tempfile::tempdir().unwrap();
    // Produce a real static WebP by converting a PNG first.
    let png = png_rgba(20, 10);
    let first = stage(dir.path(), &png);
    process_staged(
        &first,
        "image/png",
        png.len() as i64,
        false,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    let webp_bytes = std::fs::read(&first).unwrap();

    let staged = stage(dir.path(), &webp_bytes);
    let p = process_staged(
        &staged,
        "image/webp",
        webp_bytes.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert_eq!(p.content_type, "image/webp");
    assert!(!p.converted);
    assert_eq!(p.meta.conversion_note, None);
    assert!(p.meta.has_alpha);
    assert!(!original_path(&staged).exists());
    assert_eq!(std::fs::read(&staged).unwrap(), webp_bytes);
}

/// `process_staged` on `bytes` labelled `label`, with the path they were staged at.
fn process(dir: &Path, bytes: &[u8], label: &str) -> (PathBuf, Result<Processed, AssetError>) {
    let staged = stage(dir, bytes);
    let result = process_staged(
        &staged,
        label,
        bytes.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    );
    (staged, result)
}

#[test]
fn svg_and_pdf_are_stored_as_they_arrive() {
    let dir = tempfile::tempdir().unwrap();
    let svg = b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
    let (staged, p) = process(dir.path(), svg, "image/svg+xml");
    let p = p.unwrap();
    assert_eq!(p.content_type, "image/svg+xml");
    assert!(!p.converted);
    assert_eq!(p.meta.conversion_note.as_deref(), Some("svg"));
    assert_eq!(p.meta.width, None);
    assert!(!derivative_path(&staged, Variant::Thumb).exists());

    let pdf = shadowcat_test_support::pdf_over(vec![1; 1024]);
    let (staged, p) = process(dir.path(), &pdf, "application/octet-stream");
    let p = p.unwrap();
    assert_eq!(p.content_type, "application/pdf");
    assert_eq!(p.meta.original_content_type, "application/pdf");
    assert!(!p.meta.original_retained);
    assert_eq!(std::fs::read(&staged).unwrap(), pdf);
}

/// A still WebP file in `dir`.
fn stage_webp(dir: &Path) -> PathBuf {
    let staged = stage(dir, &png_rgba(64, 64));
    let image = image::load_from_memory(&std::fs::read(&staged).unwrap()).unwrap();
    image.save_with_format(&staged, ImageFormat::WebP).unwrap();
    staged
}

/// A damaged image is refused: one that never decodes, one cut short, and an animation whose
/// first frame is whole and whose later frames are not.
#[test]
fn a_damaged_image_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let jpeg = jpeg_rgb(64, 64);
    let mut png = Cursor::new(Vec::new());
    RgbaImage::from_fn(64, 64, |x, y| image::Rgba([x as u8, y as u8, 9, 255]))
        .write_to(&mut png, ImageFormat::Png)
        .unwrap();
    let png = png.into_inner();
    let gif = gif_two_frames();
    let webp = std::fs::read(stage_webp(dir.path())).unwrap();
    let cases: [(&[u8], &str); 6] = [
        (b"\x89PNG\r\n\x1a\nthis is not a png", "image/png"),
        (&png[..png.len() / 2], "image/png"),
        (&jpeg[..40], "image/jpeg"),
        (&jpeg[..jpeg.len() / 2], "image/jpeg"),
        (&webp[..webp.len() / 2], "image/webp"),
        (&gif[..gif.len() - 12], "image/gif"),
    ];
    for (bytes, label) in cases {
        match process(dir.path(), bytes, label).1 {
            Err(AssetError::Rejected(m)) => assert!(m.contains("damaged"), "{m}"),
            other => panic!("{label} of {} bytes: {other:?}", bytes.len()),
        }
    }
}

/// A GIF whose header declares a 65535×65535 canvas and whose one frame is a single pixel: a few
/// dozen bytes on disk, ~17 GiB if the canvas were allocated.
fn gif_with_huge_canvas() -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut encoder =
            gif::Encoder::new(&mut out, 65535, 65535, &[0, 0, 0, 255, 255, 255]).unwrap();
        let frame = gif::Frame {
            width: 1,
            height: 1,
            buffer: std::borrow::Cow::Borrowed(&[1]),
            ..gif::Frame::default()
        };
        encoder.write_frame(&frame).unwrap();
    }
    out
}

#[test]
fn gif_with_huge_declared_canvas_is_refused_before_any_canvas_allocates() {
    let dir = tempfile::tempdir().unwrap();
    let input = gif_with_huge_canvas();
    let staged = stage(dir.path(), &input);
    // If either the animation probe or the decode allocated the declared
    // canvas this test would exhaust memory instead of returning.
    let p = process_staged(
        &staged,
        "image/gif",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert!(!p.converted);
    assert_eq!(p.content_type, "image/gif");
    assert!(!p.meta.animated);
    assert_eq!(p.meta.width, None);
    assert!(p
        .meta
        .conversion_note
        .as_deref()
        .is_some_and(|n| n.starts_with("decode failed")));
    assert!(!derivative_path(&staged, Variant::Thumb).exists());
    assert_eq!(std::fs::read(&staged).unwrap(), input);
}

#[test]
fn png_over_the_axis_bound_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    // A 1×(MAX+1) PNG is cheap to encode (one column) but declares an axis
    // over the bound.
    let img = RgbaImage::from_pixel(1, MAX_DECODE_AXIS_PX + 1, image::Rgba([1, 2, 3, 255]));
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).unwrap();
    let input = out.into_inner();
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/png",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert!(!p.converted);
    assert_eq!(p.meta.width, None);
    assert!(p
        .meta
        .conversion_note
        .as_deref()
        .is_some_and(|n| n.starts_with("decode failed")));
}

#[test]
fn write_derivatives_regenerates_from_canonical() {
    let dir = tempfile::tempdir().unwrap();
    let input = jpeg_rgb(1024, 256);
    let staged = stage(dir.path(), &input);
    process_staged(
        &staged,
        "image/jpeg",
        input.len() as i64,
        false,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    let thumb = derivative_path(&staged, Variant::Thumb);
    let preview = derivative_path(&staged, Variant::Preview);
    // Renamed rather than deleted (both stay inside `dir`, cleaned up by its own drop) --
    // simulates the derivative being absent without a permanent-delete call.
    std::fs::rename(&thumb, thumb.with_extension("removed")).unwrap();
    std::fs::rename(&preview, preview.with_extension("removed")).unwrap();

    write_derivatives(&staged, &test_trash()).unwrap();
    assert_eq!(webp_dims(&thumb), (128, 32));
    assert_eq!(webp_dims(&preview), (512, 128));

    // A canonical that does not decode is an error, not a silent no-op.
    let bad = stage(dir.path(), b"not an image at all");
    assert!(write_derivatives(&bad, &test_trash()).is_err());
}

#[test]
fn sibling_suffixes_are_the_variant_suffixes_plus_orig_and_sheet() {
    let c = Path::new("c");
    assert_eq!(
        sibling_paths(c).to_vec(),
        vec![
            original_path(c),
            derivative_path(c, Variant::Thumb),
            derivative_path(c, Variant::Preview),
            crate::data::asset::process::with_suffix(
                c,
                crate::data::asset::process::audio::OPUS_SUFFIX
            ),
            crate::data::asset::process::with_suffix(
                c,
                crate::data::asset::process::audio::WEBM_SUFFIX
            ),
            with_suffix(c, ".sheet.webp"),
            with_suffix(c, ".sheet.json"),
        ]
    );
    assert_eq!(
        SIBLING_SUFFIXES,
        [
            ".orig",
            ".thumb.webp",
            ".preview.webp",
            ".opus.ogg",
            ".opus.webm",
            ".sheet.webp",
            ".sheet.json"
        ]
    );
}

#[test]
fn suffix_paths_keep_the_directory_and_append_to_the_file_name() {
    let canonical = Path::new("worlds").join("abc");
    assert_eq!(
        derivative_path(&canonical, Variant::Thumb),
        Path::new("worlds").join("abc.thumb.webp")
    );
    assert_eq!(
        derivative_path(&canonical, Variant::Preview),
        Path::new("worlds").join("abc.preview.webp")
    );
    assert_eq!(
        original_path(&canonical),
        Path::new("worlds").join("abc.orig")
    );
}

/// A 3-frame `w`×`h` GIF with distinct solid colors and delays 100/200/300 ms.
fn gif_frames_ms(w: u32, h: u32, delays_ms: &[u32]) -> Vec<u8> {
    use image::codecs::gif::GifEncoder;
    use image::{Delay, Frame};
    let colors = [
        image::Rgba([255, 0, 0, 255]),
        image::Rgba([0, 255, 0, 255]),
        image::Rgba([0, 0, 255, 255]),
    ];
    let mut out = Cursor::new(Vec::new());
    {
        let mut enc = GifEncoder::new(&mut out);
        let frames = delays_ms.iter().enumerate().map(|(i, ms)| {
            Frame::from_parts(
                RgbaImage::from_pixel(w, h, colors[i % colors.len()]),
                0,
                0,
                Delay::from_numer_denom_ms(*ms, 1),
            )
        });
        enc.encode_frames(frames).unwrap();
    }
    out.into_inner()
}

#[test]
fn generate_grid_sheet_tiles_a_three_frame_gif_with_its_timings() {
    let dir = tempfile::tempdir().unwrap();
    let input = gif_frames_ms(4, 4, &[100, 200, 300]);
    let staged = stage(dir.path(), &input);

    let meta = generate_grid_sheet(&staged, "image/gif", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!(meta.count, 3);
    assert_eq!(meta.rows, 2);
    assert_eq!(meta.cols, 2);
    assert_eq!(meta.frame_ms, vec![100, 200, 300]);
    assert_eq!((meta.width, meta.height), (4, 4));

    let sheet = with_suffix(&staged, ".sheet.webp");
    let json = with_suffix(&staged, ".sheet.json");
    assert!(sheet.exists());
    assert!(json.exists());
    let round: SheetMeta = serde_json::from_slice(&std::fs::read(&json).unwrap()).unwrap();
    assert_eq!(round, meta);
}

#[test]
fn a_still_image_produces_no_sheet() {
    let dir = tempfile::tempdir().unwrap();
    let input = png_rgba(16, 16);
    let staged = stage(dir.path(), &input);
    let p = process_staged(
        &staged,
        "image/png",
        input.len() as i64,
        false,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    assert!(p.meta.sheet.is_none());
    assert!(!with_suffix(&staged, ".sheet.webp").exists());
    assert!(!with_suffix(&staged, ".sheet.json").exists());
}

#[test]
fn a_grid_over_the_max_axis_downscales_every_frame_uniformly() {
    let dir = tempfile::tempdir().unwrap();
    // 9 frames of 1500×1500: a 3×3 tiling would reach 4500px, over the cap.
    let input = gif_frames_ms(1500, 1500, &[100, 100, 100, 100, 100, 100, 100, 100, 100]);
    let staged = stage(dir.path(), &input);

    let meta = generate_grid_sheet(&staged, "image/gif", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!((meta.rows, meta.cols, meta.count), (3, 3, 9));
    assert!(meta.width < 1500, "downscaled: {}", meta.width);
    assert!(meta.height < 1500, "downscaled: {}", meta.height);
    assert_eq!(
        meta.width, meta.height,
        "uniform downscale keeps square frames square"
    );
    // The written sheet's own dimensions are exactly the tiled downscaled frames.
    assert_eq!(
        webp_dims(&with_suffix(&staged, ".sheet.webp")),
        (meta.width * meta.cols, meta.height * meta.rows)
    );
}

#[test]
fn reprocessing_the_same_animation_regenerates_an_identical_sheet() {
    let dir = tempfile::tempdir().unwrap();
    let input = gif_two_frames();
    let first = stage(dir.path(), &input);
    let p1 = process_staged(
        &first,
        "image/gif",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    let second = stage(dir.path(), &input);
    let p2 = process_staged(
        &second,
        "image/gif",
        input.len() as i64,
        true,
        Default::default(),
        crate::config::DEFAULT_IMAGE_MAX_BYTES,
        &test_trash(),
    )
    .unwrap();
    let s1 = p1.meta.sheet.expect("first processing derives a sheet");
    let s2 = p2.meta.sheet.expect("reprocessing regenerates a sheet");
    assert_eq!(s1, s2);
}

#[test]
fn the_committed_animated_webp_fixture_decodes_through_the_webp_arm() {
    let bytes = include_bytes!("tests/fixtures/animated-4f-8x8.webp");
    let dir = tempfile::tempdir().unwrap();
    let staged = stage(dir.path(), bytes);

    let meta = generate_grid_sheet(&staged, "image/webp", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!(meta.count, 4);
    assert_eq!(meta.rows, 2);
    assert_eq!(meta.cols, 2);
    assert_eq!(meta.frame_ms, vec![100, 100, 100, 100]);
    assert_eq!((meta.width, meta.height), (8, 8));

    let sheet = with_suffix(&staged, ".sheet.webp");
    let json = with_suffix(&staged, ".sheet.json");
    assert!(sheet.exists());
    assert!(json.exists());
    let round: SheetMeta = serde_json::from_slice(&std::fs::read(&json).unwrap()).unwrap();
    assert_eq!(round, meta);

    // Frame index 2 tiles at (col = 2 % 2, row = 2 / 2) = (0, 1); the fixture
    // paints frame i's rows 2i/2i+1 red/blue, so that tile's rows 4/5 are
    // red/blue. The VP8L decode of the fixture's pure red/blue lands one
    // channel-step off (a fixed-point color-transform inversion artifact of
    // the decoder), so the assertion pins the decoded values.
    let img = ImageReader::open(&sheet)
        .unwrap()
        .with_guessed_format()
        .unwrap()
        .decode()
        .unwrap()
        .to_rgba8();
    let (col, row) = (2 % meta.cols, 2 / meta.cols);
    let tile = image::imageops::crop_imm(
        &img,
        col * meta.width,
        row * meta.height,
        meta.width,
        meta.height,
    )
    .to_image();
    assert_eq!(tile.get_pixel(0, 4).0, [254, 0, 0, 255]);
    assert_eq!(tile.get_pixel(0, 5).0, [0, 0, 254, 255]);
}

#[test]
fn generate_grid_sheet_composites_a_sub_rect_frame_at_its_offset() {
    // Committed fixture (123 bytes): an 8×8 logical screen; frame 0 solid red, frame 1 a 4×4
    // blue sub-image at left=2, top=2 (written with Pillow — the vendored `image` crate's
    // `GifEncoder` drops `Frame::left`/`top` when encoding, so an in-test generated fixture
    // can never carry a real offset, exactly why the animated-WebP fixture is committed too).
    // The decoder must composite the sub-rect at its offset, not smear it from (0,0).
    let bytes = include_bytes!("tests/fixtures/offset-4x4-at-2x2.gif");
    let dir = tempfile::tempdir().unwrap();
    let staged = stage(dir.path(), bytes);

    let meta = generate_grid_sheet(&staged, "image/gif", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!((meta.count, meta.rows, meta.cols), (2, 1, 2));
    assert_eq!((meta.width, meta.height), (8, 8));

    let sheet = with_suffix(&staged, ".sheet.webp");
    let img = ImageReader::open(&sheet)
        .unwrap()
        .with_guessed_format()
        .unwrap()
        .decode()
        .unwrap()
        .to_rgba8();
    // Tile 1 (the second frame) is the red canvas with the blue 4×4 block at (2,2) — a
    // decoder that yielded the raw sub-rect instead would paint blue at (0,0). Channel
    // thresholds, not exact values: the VP8L round-trip lands pure red/blue one step off
    // (the same decoder artifact the fixture test above pins).
    let tile1 = image::imageops::crop_imm(&img, meta.width, 0, meta.width, meta.height).to_image();
    let blue_at =
        |x: u32, y: u32| tile1.get_pixel(x, y).0[2] >= 250 && tile1.get_pixel(x, y).0[0] <= 10;
    let red_at =
        |x: u32, y: u32| tile1.get_pixel(x, y).0[0] >= 250 && tile1.get_pixel(x, y).0[2] <= 10;
    assert!(
        blue_at(3, 3),
        "offset block center: {:?}",
        tile1.get_pixel(3, 3)
    );
    assert!(blue_at(2, 2), "block corner: {:?}", tile1.get_pixel(2, 2));
    assert!(
        red_at(0, 0),
        "outside the block: {:?}",
        tile1.get_pixel(0, 0)
    );
    assert!(red_at(6, 6), "past the block: {:?}", tile1.get_pixel(6, 6));
}

#[test]
fn generate_grid_sheet_clamps_a_zero_delay_frame_to_the_floor() {
    let dir = tempfile::tempdir().unwrap();
    let staged = stage(dir.path(), &gif_frames_ms(4, 4, &[100, 0, 300]));

    let meta = generate_grid_sheet(&staged, "image/gif", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!(meta.frame_ms, vec![100, 100, 300]);
}

#[test]
fn generate_grid_sheet_never_exceeds_the_max_axis_after_downscale() {
    let dir = tempfile::tempdir().unwrap();
    // 257 frames of 250×250 tile 17 wide: the naive round() lands each frame at 241 px and
    // the sheet at 17×241 = 4097, one pixel over the cap — floor() must hold it under.
    let input = gif_frames_ms(250, 250, &[100].repeat(257));
    let staged = stage(dir.path(), &input);

    let meta = generate_grid_sheet(&staged, "image/gif", &test_trash())
        .unwrap()
        .unwrap();
    assert_eq!(meta.cols, 17);
    assert!(
        meta.width * meta.cols <= 4096,
        "tiled width {} over the cap",
        meta.width * meta.cols
    );
    assert!(
        meta.height * meta.rows <= 4096,
        "tiled height {} over the cap",
        meta.height * meta.rows
    );
}

/// A failed rename trashes the temporary derivative file. Replacing the discard with an outright
/// removal leaves the trash empty; dropping it leaves the temporary file beside the destination.
#[test]
fn a_write_atomic_failure_trashes_its_temporary_file() {
    let dir = tempfile::tempdir().unwrap();
    // The destination is a non-empty directory, so the final rename cannot succeed.
    let dest = dir.path().join("derivative.webp");
    std::fs::create_dir_all(dest.join("inner")).unwrap();
    std::fs::write(dest.join("inner").join("f"), b"x").unwrap();
    let trash = crate::trash::Trash::new(
        dir.path().join("trash"),
        crate::trash::TrashRetention::default(),
    );

    assert!(write_atomic(&dest, b"derivative bytes", &trash).is_err());

    let entries = trash.list().unwrap();
    assert_eq!(entries.len(), 1);
    let name = entries[0]
        .manifest
        .original_path
        .file_name()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    assert!(
        name.starts_with("derivative.webp.") && name.ends_with(".tmp"),
        "unexpected trashed name: {name}"
    );
    let leftovers: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".tmp"))
        .collect();
    assert!(leftovers.is_empty(), "temporary file left: {leftovers:?}");
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}

/// A 16385×1 image, one pixel wider than the decode bound allows, in `format`.
fn over_the_axis_bound(format: ImageFormat) -> Vec<u8> {
    let img = RgbImage::from_fn(MAX_DECODE_AXIS_PX + 1, 1, |x, _| {
        image::Rgb([(x % 251) as u8, (x % 13) as u8, 90])
    });
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, format).unwrap();
    out.into_inner()
}

/// A whole image over the decode bound is stored without a conversion, and the same file cut short
/// is refused, in every format that is decoded piece by piece.
#[test]
fn an_image_over_the_decode_bound_is_checked_to_its_end() {
    let dir = tempfile::tempdir().unwrap();
    for (format, label) in [
        (ImageFormat::Png, "image/png"),
        (ImageFormat::Gif, "image/gif"),
        (ImageFormat::Bmp, "image/bmp"),
        (ImageFormat::Tiff, "image/tiff"),
        (ImageFormat::Jpeg, "image/jpeg"),
    ] {
        let whole = over_the_axis_bound(format);
        let (_, p) = process(dir.path(), &whole, label);
        let p = p.unwrap_or_else(|e| panic!("{label} whole: {e:?}"));
        assert!(!p.converted, "{label}");
        assert!(
            p.meta
                .conversion_note
                .as_deref()
                .is_some_and(|n| n.starts_with("decode failed")),
            "{label}"
        );
        let (_, cut) = process(dir.path(), &whole[..whole.len() * 2 / 3], label);
        assert!(
            matches!(cut, Err(AssetError::Rejected(_))),
            "{label} cut: {cut:?}"
        );
    }
}

/// A lossless WebP of 8200×8200 pixels, made by an ordinary encoder, is over the allocation bound.
#[test]
fn a_webp_over_the_decode_bound_is_checked_to_its_end() {
    const BIG: &[u8] = include_bytes!("../../../../tests/fixtures/uploads/over-bound.webp");
    let dir = tempfile::tempdir().unwrap();
    let (_, whole) = process(dir.path(), BIG, "image/webp");
    let whole = whole.unwrap();
    assert!(!whole.converted);
    assert!(whole
        .meta
        .conversion_note
        .as_deref()
        .is_some_and(|n| n.starts_with("decode failed")));
    let (_, cut) = process(dir.path(), &BIG[..BIG.len() - 6], "image/webp");
    assert!(matches!(cut, Err(AssetError::Rejected(_))), "{cut:?}");
}

/// The avatar check refuses a JPEG that was cut short, as an asset upload does, though the decoder
/// alone accepts it.
#[test]
fn a_cut_short_jpeg_is_not_decodable() {
    let whole = jpeg_rgb(64, 64);
    check_decodable(&whole).unwrap();
    check_decodable(&whole[..whole.len() - 40]).unwrap_err();
}

/// A made image is read back before it is stored: a whole one is stored, and when any file of a
/// set fails the read-back none of the set is stored and no temporary file is left.
#[test]
fn a_made_image_that_fails_its_read_back_stores_nothing() {
    let whole = encode_webp(
        &DynamicImage::ImageRgba8(RgbaImage::from_pixel(
            64,
            64,
            image::Rgba([10, 200, 30, 255]),
        )),
        Encoding {
            lossless: true,
            quality: LOSSY_QUALITY,
        },
    )
    .unwrap();
    let cut = whole[..whole.len() / 2].to_vec();
    let dir = tempfile::tempdir().unwrap();
    let thumb = dir.path().join("asset.thumb.webp");

    write_checked(
        &[(thumb.clone(), whole.clone())],
        &check_made_image,
        &test_trash(),
    )
    .unwrap();
    assert_eq!(std::fs::read(&thumb).unwrap(), whole);

    let other = tempfile::tempdir().unwrap();
    let (thumb, preview) = (
        other.path().join("a.thumb.webp"),
        other.path().join("a.preview.webp"),
    );
    let err = write_checked(
        &[(thumb.clone(), whole), (preview.clone(), cut)],
        &check_made_image,
        &test_trash(),
    )
    .unwrap_err();
    assert!(is_unreadable(&err), "{err}");
    assert_eq!(std::fs::read_dir(other.path()).unwrap().count(), 0);
    assert!(!thumb.exists() && !preview.exists());
}

/// A BMP file of 54 bytes: the file header and a 40-byte info header, 24 bits per pixel, that state
/// `width` x `height` pixels and are followed by no pixel at all.
fn header_only_bmp(width: u32, height: u32) -> Vec<u8> {
    let mut bmp = vec![0u8; 54];
    bmp[..2].copy_from_slice(b"BM");
    bmp[10..14].copy_from_slice(&54u32.to_le_bytes());
    bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
    bmp[18..22].copy_from_slice(&width.to_le_bytes());
    bmp[22..26].copy_from_slice(&height.to_le_bytes());
    bmp[26..28].copy_from_slice(&1u16.to_le_bytes());
    bmp[28..30].copy_from_slice(&24u16.to_le_bytes());
    bmp
}

/// A BMP whose header states 65535 x 65535 pixels (about 13 GB decoded) and holds none is refused.
/// The test pins the refusal only: it does not measure the memory, and on an OS that overcommits an
/// allocation in proportion to the stated size would still end in the same refusal.
#[test]
fn a_bmp_that_states_a_huge_size_and_holds_no_pixels_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, huge) = process(dir.path(), &header_only_bmp(65_535, 65_535), "image/bmp");
    assert!(matches!(huge, Err(AssetError::Rejected(_))), "{huge:?}");
}

/// An error a decoder reports as invalid data is not the error of a made file that failed its
/// read-back.
#[test]
fn only_the_error_of_a_made_file_is_unreadable() {
    assert!(!is_unreadable(&io::Error::from(io::ErrorKind::InvalidData)));
    assert!(!is_unreadable(&io::Error::new(
        io::ErrorKind::InvalidData,
        "a frame is damaged"
    )));
    assert!(is_unreadable(&unreadable(Path::new("a.webp"), "cut")));
}

/// Runs the upload pipeline on `bytes` as `label` with `max_image_bytes` as the image size limit.
fn process_with_limit(
    bytes: &[u8],
    label: &str,
    max_image_bytes: u64,
) -> Result<Processed, AssetError> {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("staged");
    std::fs::write(&staged, bytes).unwrap();
    let trash = Trash::new(
        dir.path().join("trash"),
        crate::trash::TrashRetention::Disabled,
    );
    process_staged(
        &staged,
        label,
        bytes.len() as i64,
        false,
        Default::default(),
        max_image_bytes,
        &trash,
    )
}

/// A PNG one byte over the limit is refused with a message that names the limit.
#[test]
fn an_image_one_byte_over_the_size_limit_is_refused() {
    let png = png_rgba(8, 8);
    let result = process_with_limit(&png, "image/png", png.len() as u64 - 1);
    assert!(
        matches!(&result, Err(AssetError::Rejected(m)) if m.contains("larger than the server's") && m.contains("bytes")),
        "{result:?}"
    );
}

/// A PNG exactly at the limit is accepted.
#[test]
fn an_image_exactly_at_the_size_limit_is_accepted() {
    let png = png_rgba(8, 8);
    assert!(process_with_limit(&png, "image/png", png.len() as u64).is_ok());
}

/// The refusal names a limit that is a whole number of mebibytes in MB.
#[test]
fn the_size_limit_message_names_whole_megabytes() {
    let message = refuse_over_image_limit(2 * MIB + 1, 2 * MIB).unwrap_err();
    assert!(
        matches!(&message, AssetError::Rejected(m) if m.contains("2 MB")),
        "{message:?}"
    );
}

/// A file that is not an image is not held to the image size limit.
#[test]
fn a_non_image_over_the_image_size_limit_is_accepted() {
    let json = br#"{"a": "a document larger than the limit"}"#;
    assert!(process_with_limit(json, "application/json", 4).is_ok());
}
