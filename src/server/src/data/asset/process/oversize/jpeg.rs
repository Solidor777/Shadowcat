//! This module checks a JPEG that is over the decode bound.
//!
//! A baseline (sequential, single-scan) JPEG is decoded in full a band of rows at a time, so the
//! memory used depends on the image width and not on its height. A progressive or multi-scan JPEG
//! keeps every DCT coefficient until its last scan (ITU-T T.81 annex G), so it is decoded whole, one
//! whole-image decode at a time across the server, and refused when its coefficients would not fit
//! `MAX_WHOLE_DECODE_BYTES`. The estimate counts the coefficients, and for a progressive frame the
//! second copy of them that the decoder makes while it reads each scan; the decoder's rows of output
//! pixels and its tables are small beside them.

use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek};

use zune_jpeg::zune_core::options::DecoderOptions;
use zune_jpeg::{JpegDecoder, ScanlineReadStatus, ScanlineStatus};

use super::whole::{exclusive, MAX_WHOLE_DECODE_BYTES};
use super::{cannot_check, damaged_image};
use crate::data::asset::AssetError;

/// Largest side a JPEG frame header can state (ITU-T T.81 B.2.2: 16 bits).
const MAX_JPEG_AXIS: usize = u16::MAX as usize;

/// Rows the decoder converts per call. At least the tallest band the decoder produces at once, which
/// is 9 rows for each unit of the largest vertical sampling factor (4): 36 rows.
const BAND_ROWS: usize = 40;

/// Bytes the decoder keeps for one 8 x 8 block of one component of a progressive frame: 64
/// coefficients of 2 bytes (zune-jpeg `JpegDecoder::progressive_mcus_buffer`, a `Vec<i16>` per
/// component), held twice. `JpegDecoder::scanline_output` turns on incremental mode, so
/// `prepare_for_scan_decode` enables `mcu_checkpoints_enabled` and each scan decodes into a copy of
/// the coefficients of the components it touches (`progressive_scan_buffer`, filled by
/// `decode_progressive_scan`), then swaps the copy in. The swapped-out vector keeps its capacity,
/// so every component that any scan touched holds both copies at the peak.
const PROGRESSIVE_BLOCK_BYTES: u64 = 64 * 2 * 2;

/// Bytes the decoder keeps for one 8 x 8 block of one component of any other frame that is not
/// streamed (a multi-scan sequential frame): 64 dequantized coefficients of 4 bytes (zune-jpeg
/// `JpegDecoder::baseline_coefficients`, a `Vec<i32>` per component).
const SEQUENTIAL_BLOCK_BYTES: u64 = 64 * 4;

/// What the check needs to know about a JPEG before it decodes it.
struct Layout {
    /// The start-of-frame marker code (ITU-T T.81 table B.1): 0xC0 baseline, 0xC1 extended
    /// sequential, 0xC2 progressive.
    frame: u8,
    /// Frame width in pixels.
    width: u64,
    /// Frame height in pixels.
    height: u64,
    /// The horizontal and vertical sampling factor of each component.
    sampling: Vec<(u64, u64)>,
    /// How many components the first scan holds.
    first_scan_components: usize,
}

impl Layout {
    /// Whether the decoder reads the image one band of rows at a time: a baseline or extended
    /// sequential frame whose first scan holds every component. Any other frame keeps the
    /// coefficients of the whole image until its last scan.
    fn is_streamed(&self) -> bool {
        matches!(self.frame, 0xC0 | 0xC1) && self.first_scan_components == self.sampling.len()
    }

    /// Bytes one 8 x 8 block of one component takes while the whole image is held: a progressive
    /// frame (SOF2, or its arithmetic-coded form SOF10) holds its 2-byte coefficients twice
    /// (`PROGRESSIVE_BLOCK_BYTES`), every other frame holds 4-byte ones once.
    fn block_bytes(&self) -> u64 {
        if matches!(self.frame, 0xC2 | 0xCA) {
            PROGRESSIVE_BLOCK_BYTES
        } else {
            SEQUENTIAL_BLOCK_BYTES
        }
    }

    /// Bytes the decoder holds for the coefficients of the whole image (ITU-T T.81 A.2): every
    /// component is stored as whole 8 x 8 blocks padded to a whole number of minimum coded units
    /// (MCUs; the largest sampling factors of the frame set the MCU size), or to whole blocks when
    /// the frame has one component and so no interleaving.
    fn coefficient_bytes(&self) -> u64 {
        let blocks = |pixels: u64, per_mcu: u64| pixels.div_ceil(8 * per_mcu);
        if self.sampling.len() == 1 {
            return blocks(self.width, 1) * blocks(self.height, 1) * self.block_bytes();
        }
        let h_max = self.sampling.iter().map(|s| s.0).max().unwrap_or(1);
        let v_max = self.sampling.iter().map(|s| s.1).max().unwrap_or(1);
        let mcus = blocks(self.width, h_max) * blocks(self.height, v_max);
        self.sampling
            .iter()
            .map(|(h, v)| mcus * h * v * self.block_bytes())
            .sum()
    }
}

/// Decodes the whole JPEG in `file` (BLOCKING). `AssetError::Rejected` when it is damaged, or when
/// it is progressive or multi-scan and too large to decode whole.
pub(super) fn check(file: File) -> Result<(), AssetError> {
    let refused = |e: &dyn std::fmt::Display| damaged_image(format!("over the decode bound: {e}"));
    let layout = layout(BufReader::new(file.try_clone()?)).map_err(|e| refused(&e))?;
    if layout.is_streamed() {
        return decode(file).map_err(|e| refused(&e));
    }
    if layout.coefficient_bytes() > MAX_WHOLE_DECODE_BYTES {
        return Err(cannot_check(
            "a progressive or multi-scan JPEG of this size needs more than 1 GiB of memory to read",
            "Re-save it as an ordinary (baseline) JPEG, or as a lossy WebP, and upload it again.",
        ));
    }
    exclusive(|| decode(file)).map_err(|e| refused(&e))
}

/// Decodes every row of the JPEG in `file` and reads to its end, holding one band of rows. Strict
/// mode makes a file that ends early, or whose entropy-coded data does not decode, an error where
/// the decoder would otherwise fill the rest with grey.
fn decode(mut file: File) -> Result<(), String> {
    // The layout read shares this handle's cursor, so the decode starts from the top.
    file.rewind().map_err(|e| e.to_string())?;
    let options = DecoderOptions::default()
        .set_max_width(MAX_JPEG_AXIS)
        .set_max_height(MAX_JPEG_AXIS)
        .set_strict_mode(true);
    let mut decoder = JpegDecoder::new_with_options(BufReader::new(file), options);
    let mut session = decoder.scanline_output();
    let started = session.start().map_err(|e| e.to_string())?;
    if started != ScanlineStatus::Ready {
        return Err("the file ends inside its headers".to_string());
    }
    let row_bytes = session
        .output_row_bytes()
        .ok_or("the row size is not known")?;
    let mut band = vec![0u8; row_bytes * BAND_ROWS];
    loop {
        match session
            .read_scanlines(&mut band, row_bytes)
            .map_err(|e| e.to_string())?
        {
            ScanlineReadStatus::RowsProcessed { .. } => {}
            ScanlineReadStatus::Complete => break,
            _ => return Err("the file ends before its last row".to_string()),
        }
    }
    match session.finish().map_err(|e| e.to_string())? {
        ScanlineStatus::Complete => Ok(()),
        _ => Err("the file ends before its last scan".to_string()),
    }
}

/// Reads the frame header and the first scan header of a JPEG by walking its marker segments (ITU-T
/// T.81 annex B), holding one segment at a time.
fn layout(mut reader: impl BufRead) -> io::Result<Layout> {
    let short = || {
        io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "the file ends inside its headers",
        )
    };
    let mut frame = None;
    loop {
        let marker = next_marker(&mut reader)?;
        match marker {
            // End of image, start of image and the markers that carry no length.
            0xD8 | 0x01 => continue,
            0xD9 => return Err(short()),
            _ => {}
        }
        let mut length = [0u8; 2];
        reader.read_exact(&mut length)?;
        let body = u64::from(u16::from_be_bytes(length)).saturating_sub(2);
        let is_frame = matches!(marker, 0xC0..=0xCF) && !matches!(marker, 0xC4 | 0xC8 | 0xCC);
        if !is_frame && marker != 0xDA {
            io::copy(&mut (&mut reader).take(body), &mut io::sink())?;
            continue;
        }
        let mut segment = Vec::new();
        (&mut reader).take(body).read_to_end(&mut segment)?;
        if is_frame {
            // Precision, height, width, component count, then id, sampling and table per component.
            let at = |i: usize| segment.get(i).copied().ok_or_else(short);
            let count = usize::from(at(5)?);
            let mut sampling = Vec::new();
            for component in 0..count {
                let packed = at(7 + 3 * component)?;
                sampling.push((u64::from(packed >> 4), u64::from(packed & 15)));
            }
            if sampling.is_empty() || sampling.iter().any(|&(h, v)| h == 0 || v == 0) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "the frame header states no usable components",
                ));
            }
            frame = Some((
                marker,
                u64::from(u16::from_be_bytes([at(3)?, at(4)?])),
                u64::from(u16::from_be_bytes([at(1)?, at(2)?])),
                sampling,
            ));
        } else if let Some((frame, width, height, sampling)) = frame.take() {
            return Ok(Layout {
                frame,
                width,
                height,
                sampling,
                first_scan_components: usize::from(segment.first().copied().ok_or_else(short)?),
            });
        } else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "a scan comes before the frame header",
            ));
        }
    }
}

/// Reads to the next marker and returns its code: skips the bytes of entropy-coded data, a stuffed
/// zero after 0xFF, a restart marker (ITU-T T.81 B.1.1.2 and F.1.2.3) and fill bytes.
fn next_marker(reader: &mut impl BufRead) -> io::Result<u8> {
    let mut byte = [0u8; 1];
    loop {
        loop {
            let buffered = reader.fill_buf()?;
            if buffered.is_empty() {
                return Err(io::ErrorKind::UnexpectedEof.into());
            }
            match buffered.iter().position(|&b| b == 0xFF) {
                Some(at) => {
                    reader.consume(at + 1);
                    break;
                }
                None => {
                    let all = buffered.len();
                    reader.consume(all);
                }
            }
        }
        reader.read_exact(&mut byte)?;
        while byte[0] == 0xFF {
            reader.read_exact(&mut byte)?;
        }
        if byte[0] != 0 && !(0xD0..=0xD7).contains(&byte[0]) {
            return Ok(byte[0]);
        }
    }
}
