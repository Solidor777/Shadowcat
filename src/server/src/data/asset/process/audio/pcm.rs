//! This module reads an audio file as blocks of mono or stereo PCM, one packet at a time.
//!
//! `symphonia` finds the container and decodes every codec it has a decoder for. Opus packets are
//! decoded by libopus, because symphonia demuxes Opus and does not decode it. Blocks go to a
//! callback as they are decoded, so the memory used does not grow with the length of the file.

use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::well_known::{FORMAT_ID_FLAC, FORMAT_ID_MKV};
use symphonia::core::formats::{FormatOptions, FormatReader, TrackType};
use symphonia::core::io::MediaSourceStream;
use symphonia::core::meta::MetadataOptions;
use symphonia::core::packet::Packet;
use symphonia::core::units::Timestamp;

use super::OPUS_TARGET_SAMPLE_RATE;

/// Samples per channel in the longest packet Opus allows (120 ms at 48 kHz, RFC 6716 section 3).
const OPUS_MAX_PACKET_SAMPLES: usize = 5760;

/// One decoded run of samples.
pub(super) struct Block<'a> {
    /// Interleaved samples.
    pub(super) samples: &'a [f32],
    /// Channel count, 1 or 2.
    pub(super) channels: u16,
    /// Sample rate, Hz.
    pub(super) rate: u32,
}

/// Opens `path` with symphonia's probe, which identifies the container from the bytes.
pub(in crate::data::asset::process) fn open(path: &Path) -> Result<Box<dyn FormatReader>, String> {
    let file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    symphonia::default::get_probe()
        .probe(
            &Hint::new(),
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(|e| e.to_string())
}

/// Decodes the default audio track of `path` and passes each block to `sink` in order. An `Err`
/// means the file cannot be read to its end, holds no decodable audio, a FLAC frame failed its
/// checksum, or `sink` failed.
pub(super) fn read_pcm(
    path: &Path,
    sink: &mut dyn FnMut(Block<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let mut format = open(path)?;
    let (mut track_id, mut decoder) = select(format.as_ref())?;
    let mut any = false;
    // The timestamp the next FLAC frame must start at. The FLAC reader checks each frame's
    // CRC-16 (RFC 9639 section 9.3) and silently skips a frame that fails, so a skipped frame
    // shows as a gap in the frame timestamps. The first frame starts at 0.
    let mut flac_next =
        (format.format_info().format == FORMAT_ID_FLAC).then(|| Timestamp::from(0i64));
    // A FLAC whose STREAMINFO states no total sample count gives the reader nothing to compare the
    // end of the stream with, so a damaged, missing or cut-off last frame ends the stream without an
    // error. Such a file must be exactly its metadata plus the frames the reader returned; the
    // running size of those frames is `flac_frame_bytes`.
    let flac_unknown_total = flac_next.is_some()
        && format
            .default_track(TrackType::Audio)
            .is_some_and(|t| t.num_frames.is_none());
    let mut flac_frame_bytes = 0u64;
    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            // A chained file starts a new logical stream here, with its own track and parameters.
            Err(Error::ResetRequired) => {
                (track_id, decoder) = select(format.as_ref())?;
                continue;
            }
            // A live recording leaves the length of its last cluster open, and the Matroska reader
            // reports the end of the file there as an error. `identify` has checked such a file to
            // be whole.
            Err(Error::IoError(e))
                if e.kind() == std::io::ErrorKind::UnexpectedEof
                    && format.format_info().format == FORMAT_ID_MKV =>
            {
                break
            }
            Err(e) => return Err(e.to_string()),
        };
        if packet.track_id != track_id {
            continue;
        }
        if let Some(expected) = flac_next {
            if packet.pts != expected {
                return Err("a FLAC frame failed its checksum".to_string());
            }
            flac_next = packet.pts.checked_add(packet.dur);
            flac_frame_bytes += packet.data.len() as u64;
        }
        // A damaged packet refuses the file: a sound is stored only when every packet decodes.
        let (raw, channels, rate) = decoder.decode(&packet)?;
        if raw.is_empty() {
            continue;
        }
        any = true;
        let folded;
        let samples = if channels > 2 {
            folded = fold_to_stereo(&raw, channels);
            &folded
        } else {
            &raw
        };
        sink(Block {
            samples,
            channels: channels.min(2) as u16,
            rate,
        })?;
    }
    if flac_unknown_total
        && flac_header_len(path)? + flac_frame_bytes
            != std::fs::metadata(path).map_err(|e| e.to_string())?.len()
    {
        return Err("a FLAC frame is missing or cut off".to_string());
    }
    if any {
        Ok(())
    } else {
        Err("no decodable audio samples".to_string())
    }
}

/// The length in bytes of everything before the first frame of the FLAC at `path`: an optional
/// ID3v2 tag (10-byte header, a syncsafe size, and a 10-byte footer when flag 0x10 is set), the
/// `fLaC` marker, and the metadata blocks (RFC 9639 section 8.1: a 4-byte header of a last-block
/// flag, a type and a 24-bit length, then the body).
fn flac_header_len(path: &Path) -> Result<u64, String> {
    let mut file = std::fs::File::open(path).map_err(|e| e.to_string())?;
    let mut pos = 0u64;
    let mut id3 = [0u8; 10];
    file.read_exact(&mut id3).map_err(|e| e.to_string())?;
    if &id3[..3] == b"ID3" {
        let size = id3[6..10]
            .iter()
            .fold(0u64, |n, b| (n << 7) | u64::from(b & 0x7F));
        pos = 10 + size + if id3[5] & 0x10 != 0 { 10 } else { 0 };
    }
    file.seek(SeekFrom::Start(pos + 4))
        .map_err(|e| e.to_string())?;
    pos += 4;
    loop {
        let mut head = [0u8; 4];
        file.read_exact(&mut head).map_err(|e| e.to_string())?;
        let body = u64::from(u32::from_be_bytes([0, head[1], head[2], head[3]]));
        pos += 4 + body;
        if head[0] & 0x80 != 0 {
            return Ok(pos);
        }
        file.seek(SeekFrom::Start(pos)).map_err(|e| e.to_string())?;
    }
}

/// The default audio track of `format` and a decoder for it.
fn select(format: &dyn FormatReader) -> Result<(u32, SourceDecoder), String> {
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| "no default audio track".to_string())?;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| "track is not audio".to_string())?;
    let decoder = if params.codec == CODEC_ID_OPUS {
        SourceDecoder::Opus(OpusSource::new(params.extra_data.as_deref())?)
    } else {
        SourceDecoder::Symphonia(
            symphonia::default::get_codecs()
                .make_audio_decoder(params, &AudioDecoderOptions::default())
                .map_err(|e| e.to_string())?,
        )
    };
    Ok((track.id, decoder))
}

/// Folds interleaved PCM of `channels` (more than 2) to stereo: the front pair is kept, and every
/// further channel (centre, LFE, surrounds) is added to both sides at half weight. libopus clamps
/// float input, so a hot centre channel cannot wrap in the encode.
fn fold_to_stereo(raw: &[f32], channels: usize) -> Vec<f32> {
    let mut out = Vec::with_capacity(raw.len() / channels * 2);
    for frame in raw.chunks_exact(channels) {
        let rest: f32 = frame[2..].iter().map(|s| 0.5 * s).sum();
        out.push(frame[0] + rest);
        out.push(frame[1] + rest);
    }
    out
}

/// The decoder of the selected track.
enum SourceDecoder {
    /// A codec symphonia decodes.
    Symphonia(Box<dyn AudioDecoder>),
    /// Opus, decoded by libopus.
    Opus(OpusSource),
}

/// Interleaved samples with their channel count and sample rate.
type Decoded = (Vec<f32>, usize, u32);

impl SourceDecoder {
    /// Decodes one packet; a damaged packet is an `Err`.
    fn decode(&mut self, packet: &Packet) -> Result<Decoded, String> {
        match self {
            SourceDecoder::Symphonia(decoder) => {
                let decoded = decoder.decode(packet).map_err(|e| e.to_string())?;
                let channels = decoded.spec().channels().count().max(1);
                let rate = decoded.spec().rate();
                let frames = decoded.samples_interleaved() / channels;
                let mut raw = vec![0.0f32; frames * channels];
                decoded.copy_to_slice_interleaved(&mut raw);
                Ok((raw, channels, rate))
            }
            SourceDecoder::Opus(source) => source.decode(packet),
        }
    }
}

/// A libopus decoder set up from a track's `OpusHead`.
struct OpusSource {
    /// The decoder. A mono or stereo track is a multistream of one stream.
    decoder: opus::MSDecoder,
    /// Output channel count.
    channels: usize,
    /// Samples per channel still to drop from the start (the encoder delay, RFC 7845 section 4.2).
    skip: usize,
}

impl OpusSource {
    /// Parses the identification header. Ogg and Matroska carry the `OpusHead` of RFC 7845
    /// section 5.1, version 1 and little endian; MP4 carries the same fields as version 0 and big
    /// endian.
    fn new(head: Option<&[u8]>) -> Result<Self, String> {
        let head = head
            .filter(|h| h.len() >= 19 && h.starts_with(b"OpusHead"))
            .ok_or_else(|| "missing OpusHead".to_string())?;
        let big_endian = head[8] == 0;
        let field = |at: usize| {
            let bytes = [head[at], head[at + 1]];
            if big_endian {
                u16::from_be_bytes(bytes)
            } else {
                u16::from_le_bytes(bytes)
            }
        };
        let channels = head[9] as usize;
        let (streams, coupled, mapping) = if head[18] == 0 {
            match channels {
                1 => (1, 0, vec![0]),
                2 => (1, 1, vec![0, 1]),
                _ => return Err("invalid OpusHead channel count".to_string()),
            }
        } else {
            let mut mapping = head
                .get(21..21 + channels)
                .filter(|m| !m.is_empty())
                .ok_or_else(|| "short OpusHead channel mapping".to_string())?
                .to_vec();
            // Mapping family 1 orders 3 channels and 5 or more as left, centre, right, ...; the
            // stereo fold needs the front pair first.
            if head[18] == 1 && channels >= 3 && channels != 4 {
                mapping.swap(1, 2);
            }
            (head[19], head[20], mapping)
        };
        let mut decoder = opus::MSDecoder::new(OPUS_TARGET_SAMPLE_RATE, streams, coupled, &mapping)
            .map_err(|e| e.to_string())?;
        decoder
            .set_gain(i32::from(field(16) as i16))
            .map_err(|e| e.to_string())?;
        Ok(Self {
            decoder,
            channels,
            skip: usize::from(field(10)),
        })
    }

    /// Decodes one packet at 48 kHz, without the encoder delay and the end padding. A damaged
    /// packet is an `Err`.
    fn decode(&mut self, packet: &Packet) -> Result<Decoded, String> {
        // libopus reads an empty packet as a lost one and invents audio for it.
        if packet.data.is_empty() {
            return Err("empty Opus packet".to_string());
        }
        let mut raw = vec![0.0f32; OPUS_MAX_PACKET_SAMPLES * self.channels];
        let frames = self
            .decoder
            .decode_float(&packet.data, &mut raw, false)
            .map_err(|e| e.to_string())?;
        let skipped = self.skip.min(frames);
        self.skip -= skipped;
        // Only the Ogg reader sets `trim_end`, in a 48 kHz time base.
        let padding = usize::try_from(packet.trim_end.get()).unwrap_or(usize::MAX);
        let end = frames.saturating_sub(padding).max(skipped);
        raw.truncate(end * self.channels);
        raw.drain(..skipped * self.channels);
        Ok((raw, self.channels, OPUS_TARGET_SAMPLE_RATE))
    }
}
