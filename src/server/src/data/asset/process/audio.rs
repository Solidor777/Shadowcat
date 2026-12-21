//! This module transcodes an uploaded audio file into Opus sibling derivatives.
//!
//! It sniffs the real container/codec via `symphonia`'s probe (never trusting the client-declared
//! `content_type`), decodes (Opus via `opus`, everything else via `symphonia`), resamples to
//! 48 kHz via `rubato`, encodes Opus (VBR) via `opus`, and
//! muxes the encoded frames into the container(s) the import selected — Ogg pages via `ogg`, WebM
//! via the `webm` submodule's own minimal EBML writer (no extra dependency for a fixed
//! single-audio-track shape) — each written as a SIBLING derivative.
//!
//! `process_staged` dispatches an `audio/` upload here before the image branch. The canonical file
//! is NEVER rewritten, unlike the image pipeline's canonical swap; the uploaded original stays
//! the playback fallback every client can request on the ordinary serve route. A file that cannot
//! be decoded is refused. There is no lazy on-demand regeneration for a minutes-long transcode.
//! `audio_upgrade` converts stored audio that has no derivative.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two crate-level deny attributes this module declares.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{with_suffix, AssetMeta, Processed};
use crate::data::asset::AssetError;

/// File-name suffix of the Ogg/Opus derivative sibling.
pub const OPUS_SUFFIX: &str = ".opus.ogg";
/// MIME type of the Ogg/Opus derivative.
pub const OPUS_CONTENT_TYPE: &str = "audio/ogg; codecs=opus";
/// File-name suffix of the WebM/Opus derivative sibling.
pub const WEBM_SUFFIX: &str = ".opus.webm";
/// MIME type of the WebM/Opus derivative.
pub const WEBM_CONTENT_TYPE: &str = "audio/webm; codecs=opus";
/// Opus's own maximum sample rate, and the pipeline's fixed resample target.
pub const OPUS_TARGET_SAMPLE_RATE: u32 = 48_000;
/// Opus frame size in milliseconds (20 ms is Opus's recommended default for VBR speech/music).
pub const OPUS_FRAME_MS: u32 = 20;
/// Samples per channel in one Opus frame at `OPUS_TARGET_SAMPLE_RATE`.
const OPUS_FRAME_SAMPLES: u64 = OPUS_TARGET_SAMPLE_RATE as u64 * OPUS_FRAME_MS as u64 / 1000;
/// The vendor string the Ogg muxer writes into `OpusTags`. `process::audio::upgrade` defines how
/// it marks a sibling current.
pub(crate) const OPUS_VENDOR_MARKER: &str = "shadowcat-opus/2";

mod encode;
mod loudness;
mod pcm;
pub(super) mod webm;

pub(crate) mod upgrade;

/// Which Opus derivative container(s) an audio import emits. Selected at import time
/// (`CreateUploadRequest.audio_containers` / the multipart `containers` field); `Both` is the
/// default because any file may be looped (a loop prefers the Ogg derivative for gapless
/// decode) while a WebKit client needs the WebM one (its `canPlayType` for Ogg/Opus is empty).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::audio::AudioContainers;
///
/// assert_eq!(AudioContainers::default(), AudioContainers::Both);
/// ```
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS, schemars::JsonSchema,
)]
#[ts(export, export_to = "../../types/generated/")]
#[serde(rename_all = "snake_case")]
pub enum AudioContainers {
    /// The Ogg sibling (`OPUS_SUFFIX`) only.
    Ogg,
    /// The WebM sibling (`WEBM_SUFFIX`) only.
    #[serde(rename = "webm")]
    WebM,
    /// Both derivatives (the import default).
    #[default]
    Both,
}

impl AudioContainers {
    /// The `(suffix, content_type)` pairs this selection emits.
    pub(crate) fn siblings(self) -> &'static [(&'static str, &'static str)] {
        match self {
            AudioContainers::Ogg => &[(OPUS_SUFFIX, OPUS_CONTENT_TYPE)],
            AudioContainers::WebM => &[(WEBM_SUFFIX, WEBM_CONTENT_TYPE)],
            AudioContainers::Both => &[
                (OPUS_SUFFIX, OPUS_CONTENT_TYPE),
                (WEBM_SUFFIX, WEBM_CONTENT_TYPE),
            ],
        }
    }
}

/// The selection a re-transcode (`replace`/`reconvert`) re-emits when the caller made no
/// explicit choice: the derivative set the asset CURRENTLY has on disk, or `Both` when it has
/// none (an asset stored without derivatives gets both).
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::audio::{effective_reencode_selection, AudioContainers};
///
/// assert_eq!(effective_reencode_selection(true, false), AudioContainers::Ogg);
/// assert_eq!(effective_reencode_selection(false, true), AudioContainers::WebM);
/// assert_eq!(effective_reencode_selection(true, true), AudioContainers::Both);
/// assert_eq!(effective_reencode_selection(false, false), AudioContainers::Both);
/// ```
pub fn effective_reencode_selection(has_ogg: bool, has_webm: bool) -> AudioContainers {
    match (has_ogg, has_webm) {
        (true, false) => AudioContainers::Ogg,
        (false, true) => AudioContainers::WebM,
        _ => AudioContainers::Both,
    }
}

/// The encoded Opus stream both containers are muxed from: the 20 ms packets, the encoder's
/// pre-skip and the exact valid-sample count the end-trim values derive from.
struct OpusStream {
    /// The encoded frames, in order.
    packets: Vec<Vec<u8>>,
    /// Encoder lookahead (samples), recorded as the container's pre-skip.
    pre_skip: u16,
    /// Total VALID samples per channel at 48 kHz (before the final frame's zero-padding) —
    /// the Ogg end-trim granule's numerator (RFC 7845: final granule = pre_skip + valid).
    total_valid: u64,
}

/// The 19-byte `OpusHead` both containers carry (Ogg as the first header packet, WebM as the
/// track's `CodecPrivate`). Channel mapping family 0 (mono/stereo), zero output gain.
fn opus_head(channels: u16, pre_skip: u16, source_rate: u32) -> Vec<u8> {
    let mut head = Vec::with_capacity(19);
    head.extend_from_slice(b"OpusHead");
    head.push(1); // version
    head.push(channels as u8);
    head.extend_from_slice(&pre_skip.to_le_bytes());
    head.extend_from_slice(&source_rate.to_le_bytes()); // input rate (informational)
    head.extend_from_slice(&0i16.to_le_bytes()); // output gain
    head.push(0); // channel mapping family 0
    head
}

/// A process-lifetime-stable-enough Ogg stream serial (uniqueness within one file is all Ogg
/// requires; a random u32 is ample — collision risk is irrelevant since each derivative is its
/// own single-stream file).
fn rand_serial() -> u32 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0)
}

/// Mux the Opus frames into Ogg pages: the `OpusHead`/`OpusTags` header packets every Ogg/Opus
/// decoder requires first, then one packet per audio frame, granule counting 48 kHz samples.
fn mux_ogg(stream: &OpusStream, channels: u16, source_rate: u32) -> Result<Vec<u8>, String> {
    mux_ogg_with_vendor(stream, channels, source_rate, OPUS_VENDOR_MARKER)
}

/// `mux_ogg` with an explicit `OpusTags` vendor string, so a file of the unmarked layout can be
/// built to exercise the upgrade sweep's selection.
fn mux_ogg_with_vendor(
    stream: &OpusStream,
    channels: u16,
    source_rate: u32,
    vendor: &str,
) -> Result<Vec<u8>, String> {
    use ogg::writing::{PacketWriteEndInfo, PacketWriter};
    let mut out = Vec::new();
    let mut writer = PacketWriter::new(&mut out);
    let serial = rand_serial();
    writer
        .write_packet(
            opus_head(channels, stream.pre_skip, source_rate),
            serial,
            PacketWriteEndInfo::EndPage,
            0,
        )
        .map_err(|e| e.to_string())?;
    // OpusTags: the encoder's vendor marker, zero user comments.
    let vendor = vendor.as_bytes();
    let mut tags = Vec::with_capacity(16 + vendor.len());
    tags.extend_from_slice(b"OpusTags");
    tags.extend_from_slice(&(vendor.len() as u32).to_le_bytes());
    tags.extend_from_slice(vendor);
    tags.extend_from_slice(&0u32.to_le_bytes());
    writer
        .write_packet(tags, serial, PacketWriteEndInfo::EndPage, 0)
        .map_err(|e| e.to_string())?;

    let frame_samples = OPUS_FRAME_SAMPLES;
    let mut granule: u64 = 0;
    let last = stream.packets.len() - 1;
    for (i, packet) in stream.packets.iter().enumerate() {
        granule += frame_samples;
        let (end, g) = if i == last {
            // RFC 7845 end-trim: the final page's granule is pre_skip + the VALID sample
            // count, never the zero-padded cumulative — otherwise every loop carries up to
            // ~20ms of trailing silence (or clips real samples when a decoder honors the
            // pre-skip shift) once per repetition.
            (
                PacketWriteEndInfo::EndStream,
                stream.pre_skip as u64 + stream.total_valid,
            )
        } else {
            (PacketWriteEndInfo::NormalPacket, granule)
        };
        writer
            .write_packet(packet.clone(), serial, end, g)
            .map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// Whether the `suffix` derivative sibling of `canonical` exists on disk — the re-transcode
/// selection (`effective_reencode_selection`) and the `?variant=opus*` serve branch both ask
/// this of the live file set, never of a recorded flag.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::audio::has_sibling;
///
/// let dir = tempfile::tempdir().unwrap();
/// let canonical = dir.path().join("uuid");
/// assert!(!has_sibling(&canonical, ".opus.ogg"));
/// std::fs::write(dir.path().join("uuid.opus.ogg"), b"x").unwrap();
/// assert!(has_sibling(&canonical, ".opus.ogg"));
/// ```
pub fn has_sibling(canonical: &Path, suffix: &str) -> bool {
    with_suffix(canonical, suffix).is_file()
}

/// A source decoded, resampled and encoded: the Opus stream both containers are muxed from and
/// the facts the container headers and the asset row need.
struct Transcoded {
    /// The encoded frames with their pre-skip and valid-sample count.
    stream: OpusStream,
    /// Channel count of the stream (1 or 2).
    channels: u16,
    /// The source's own sample rate, recorded as the `OpusHead` input rate and as
    /// `AssetMeta.sample_rate`.
    source_rate: u32,
    /// Duration of the decoded source, seconds.
    duration_secs: f64,
    /// The gain in decibels that brings the source to the shared playback loudness
    /// (`loudness::TARGET_LUFS`); `0.0` when the source cannot be measured.
    loudness_gain_db: f64,
}

impl Transcoded {
    /// Duration of the decoded source, milliseconds.
    fn duration_ms(&self) -> i64 {
        (self.duration_secs * 1000.0).round() as i64
    }
}

/// The refusal of a sound whose length is under a millisecond, so rounds to 0. The server moves a
/// playing track on once its stored length has passed, so every stored sound needs a length above 0.
pub(crate) const LENGTH_UNREADABLE: &str = "The length of this sound could not be read.";

/// Decodes `staged`, resamples to 48 kHz and encodes it (BLOCKING). The `Err` says why the file
/// cannot be converted: `LENGTH_UNREADABLE` when the decoded sound has no whole millisecond of length. The one transcode both the import pipeline and the derivative sweep
/// run, so a re-transcode of a stored original produces the encoding an import would.
fn transcode(staged: &Path) -> Result<Transcoded, String> {
    let mut encoder: Option<encode::Encoder> = None;
    let mut meter = loudness::LoudnessMeter::new();
    pcm::read_pcm(staged, &mut |block| {
        meter.push(&block);
        let encoder = match &mut encoder {
            Some(e) => e,
            None => encoder.insert(encode::Encoder::new(&block)?),
        };
        encoder.push(&block)
    })?;
    let mut transcoded = encoder
        .ok_or_else(|| "no decodable audio samples".to_string())?
        .finish()?;
    if transcoded.duration_ms() <= 0 {
        return Err(LENGTH_UNREADABLE.into());
    }
    transcoded.loudness_gain_db = meter.correction_db().unwrap_or(0.0);
    Ok(transcoded)
}

/// Measures the loudness correction of the audio file at `path` (BLOCKING): the gain in decibels
/// that brings it to the shared playback loudness, or `0.0` when the file cannot be measured
/// (silence, shorter than 400 ms). The `Err` says why the file cannot be read.
pub(crate) fn measure_loudness_gain_db(path: &Path) -> Result<f64, String> {
    let mut meter = loudness::LoudnessMeter::new();
    pcm::read_pcm(path, &mut |block| {
        meter.push(&block);
        Ok(())
    })?;
    Ok(meter.correction_db().unwrap_or(0.0))
}

/// Muxes `transcoded` into the container of the derivative named by `suffix`.
fn mux(transcoded: &Transcoded, suffix: &str) -> Result<Vec<u8>, String> {
    let Transcoded {
        stream,
        channels,
        source_rate,
        ..
    } = transcoded;
    if suffix == OPUS_SUFFIX {
        mux_ogg(stream, *channels, *source_rate)
    } else {
        webm::mux_webm(stream, *channels, *source_rate)
    }
}

/// Reads the converted sound at `path` (an `OPUS_SUFFIX` or `WEBM_SUFFIX` file) back with the
/// checks a sound upload gets (BLOCKING): its container reads as audio alone, every packet decodes,
/// and its decoded length is above 0 (`LENGTH_UNREADABLE`). The `Err` says what failed.
pub(crate) fn check_made_sound(path: &Path) -> Result<(), String> {
    // `identify` reads the container from the bytes, so the label only has to be an audio one; the
    // read of the decoded samples below is the check that the sound plays.
    let found = super::identify::identify(path, "audio/ogg").map_err(|e| e.to_string())?;
    if !found.starts_with("audio/") {
        return Err(format!("the file holds {found}"));
    }
    let mut seconds = 0.0;
    pcm::read_pcm(path, &mut |block| {
        seconds +=
            (block.samples.len() / usize::from(block.channels)) as f64 / f64::from(block.rate);
        Ok(())
    })?;
    if (seconds * 1000.0).round() <= 0.0 {
        return Err(LENGTH_UNREADABLE.into());
    }
    Ok(())
}

/// Process a staged audio upload (BLOCKING — decode/resample/encode are CPU-bound; the caller,
/// `data::asset::process_staged_blocking`, already runs this under `spawn_blocking`).
///
/// On success: the CANONICAL file at `staged` is left UNTOUCHED (byte-for-byte the arrived
/// upload; `converted: false` on the returned `Processed`, mirroring a pass-through's shape
/// even though this IS the success path — the canonical file is never swapped to the encoded
/// format), and the Opus derivative(s) the import selected are written atomically to the
/// `with_suffix(staged, …)` sibling(s). `duration_ms`/`sample_rate` are populated on the
/// returned `AssetMeta`.
///
/// Each sibling is read back with `check_made_sound` and a sibling that fails it refuses the upload
/// (`MADE_FILE_UNREADABLE`).
///
/// A file that cannot be decoded, or whose decoded length is under a millisecond, is refused with
/// `AssetError::Rejected`, so no audio is stored unconverted or without a length.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::process::audio::{process_staged_audio, AudioContainers};
///
/// let dir = tempfile::tempdir().unwrap();
/// let staged = dir.path().join("upload");
/// // A minimal 0.1 s mono 8 kHz PCM WAV (header + silence), hand-rolled like the pipeline's
/// // own fixtures.
/// let samples = 800u32;
/// let data_len = samples * 2;
/// let mut wav = Vec::new();
/// wav.extend_from_slice(b"RIFF");
/// wav.extend_from_slice(&(36 + data_len).to_le_bytes());
/// wav.extend_from_slice(b"WAVEfmt ");
/// wav.extend_from_slice(&16u32.to_le_bytes());
/// wav.extend_from_slice(&1u16.to_le_bytes());
/// wav.extend_from_slice(&1u16.to_le_bytes());
/// wav.extend_from_slice(&8_000u32.to_le_bytes());
/// wav.extend_from_slice(&16_000u32.to_le_bytes());
/// wav.extend_from_slice(&2u16.to_le_bytes());
/// wav.extend_from_slice(&16u16.to_le_bytes());
/// wav.extend_from_slice(b"data");
/// wav.extend_from_slice(&data_len.to_le_bytes());
/// wav.extend_from_slice(&vec![0u8; data_len as usize]);
/// std::fs::write(&staged, &wav).unwrap();
///
/// let processed = process_staged_audio(&staged, "audio/wav", wav.len() as i64, AudioContainers::Both).unwrap();
/// assert!(!processed.converted); // the canonical is NEVER rewritten for audio
/// assert!(processed.meta.duration_ms.is_some());
/// assert!(staged.with_file_name("upload.opus.ogg").exists());
/// ```
pub fn process_staged_audio(
    staged: &Path,
    original_content_type: &str,
    original_byte_size: i64,
    containers: AudioContainers,
) -> Result<Processed, AssetError> {
    // A missing staged file is a server fault, not a bad upload.
    std::fs::metadata(staged)?;
    let transcoded = transcode(staged).map_err(|reason| {
        tracing::info!(%reason, original_content_type, "audio upload refused");
        AssetError::Rejected(if reason == LENGTH_UNREADABLE {
            LENGTH_UNREADABLE.into()
        } else {
            "This audio file is damaged or in a format that cannot be read.".into()
        })
    })?;
    for (suffix, _content_type) in containers.siblings() {
        let bytes = mux(&transcoded, suffix).map_err(io::Error::other)?;
        // The staged stem is private to this upload, so the sibling is written in place and read
        // back; the caller moves the stem's files into the trash when the upload is refused.
        let sibling = with_suffix(staged, suffix);
        std::fs::write(&sibling, &bytes)?;
        if let Err(reason) = check_made_sound(&sibling) {
            tracing::info!(%reason, suffix, "a converted sound failed its read-back");
            return Err(AssetError::Rejected(super::MADE_FILE_UNREADABLE.into()));
        }
    }

    Ok(Processed {
        content_type: original_content_type.to_string(), // canonical stays the arrived type
        byte_size: original_byte_size,                   // canonical bytes are unchanged
        meta: AssetMeta {
            duration_ms: Some(transcoded.duration_ms()),
            sample_rate: Some(transcoded.source_rate as i64),
            loudness_gain_db: Some(transcoded.loudness_gain_db),
            ..AssetMeta::unprocessed(original_content_type, original_byte_size)
        },
        converted: false, // the CANONICAL is untouched; only sibling derivatives were added
    })
}

#[cfg(test)]
pub(crate) mod tests;
