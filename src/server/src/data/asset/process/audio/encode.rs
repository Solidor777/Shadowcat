//! This module turns decoded PCM blocks into the Opus stream both derivative containers carry.
//!
//! Blocks are resampled to 48 kHz and encoded as they arrive. Only the encoded packets are kept,
//! so a long file costs its encoded size in memory and not its decoded size.

use std::borrow::Cow;

use rubato::audioadapter_buffers::direct::InterleavedSlice;
use rubato::{
    Async, FixedAsync, Indexing, Resampler, SincInterpolationParameters, SincInterpolationType,
    WindowFunction,
};

use super::pcm::Block;
use super::{OpusStream, Transcoded, OPUS_FRAME_SAMPLES, OPUS_TARGET_SAMPLE_RATE};

/// Encodes a sequence of PCM blocks. The channel count is the first block's; the sample rate may
/// change between blocks, as it does between the parts of a chained file.
pub(super) struct Encoder {
    /// The Opus frame encoder, with the first block's channel count.
    frames: FrameEncoder,
    /// The first block's sample rate.
    source_rate: u32,
    /// The rate of the blocks now arriving.
    rate: u32,
    /// Samples per channel received at `rate`.
    rate_frames: u64,
    /// Seconds received at earlier rates.
    earlier_secs: f64,
    /// The resampler for `rate`, absent at the target rate.
    resampler: Option<BlockResampler>,
}

impl Encoder {
    /// An encoder for blocks shaped like `first`, which is not consumed.
    pub(super) fn new(first: &Block<'_>) -> Result<Self, String> {
        Ok(Self {
            frames: FrameEncoder::new(first.channels)?,
            source_rate: first.rate,
            rate: first.rate,
            rate_frames: 0,
            earlier_secs: 0.0,
            resampler: BlockResampler::for_rate(first.rate, first.channels)?,
        })
    }

    /// Encodes one block.
    pub(super) fn push(&mut self, block: &Block<'_>) -> Result<(), String> {
        if block.rate != self.rate {
            self.flush_resampler()?;
            self.earlier_secs += self.rate_frames as f64 / self.rate as f64;
            self.rate_frames = 0;
            self.rate = block.rate;
            self.resampler = BlockResampler::for_rate(block.rate, self.frames.channels)?;
        }
        self.rate_frames += block.samples.len() as u64 / block.channels as u64;
        let samples = with_channels(block.samples, block.channels, self.frames.channels);
        match &mut self.resampler {
            Some(r) => {
                let frames = &mut self.frames;
                r.push(&samples, &mut |out| frames.push(out))
            }
            None => self.frames.push(&samples),
        }
    }

    /// Ends the stream.
    pub(super) fn finish(mut self) -> Result<Transcoded, String> {
        self.flush_resampler()?;
        let channels = self.frames.channels;
        Ok(Transcoded {
            stream: self.frames.finish()?,
            channels,
            source_rate: self.source_rate,
            duration_secs: self.earlier_secs + self.rate_frames as f64 / self.rate as f64,
            loudness_gain_db: 0.0,
        })
    }

    /// Encodes what the resampler still holds.
    fn flush_resampler(&mut self) -> Result<(), String> {
        let frames = &mut self.frames;
        match &mut self.resampler {
            Some(r) => r.flush(&mut |out| frames.push(out)),
            None => Ok(()),
        }
    }
}

/// `samples` converted between mono and stereo.
fn with_channels(samples: &[f32], from: u16, to: u16) -> Cow<'_, [f32]> {
    match (from, to) {
        (1, 2) => samples.iter().flat_map(|&s| [s, s]).collect(),
        (2, 1) => samples
            .as_chunks::<2>()
            .0
            .iter()
            .map(|[left, right]| 0.5 * (left + right))
            .collect(),
        _ => Cow::Borrowed(samples),
    }
}

/// Resamples interleaved PCM to `OPUS_TARGET_SAMPLE_RATE` with `rubato`'s sinc resampler, one
/// second of input at a time.
///
/// The output has exactly `ceil(input frames * target rate / input rate)` frames and starts where the input starts.
/// The sinc filter delays its output by `output_delay` frames, so that many leading frames are
/// dropped; the last partial chunk is zero-padded to a whole chunk by `rubato`, so the tail is cut
/// to the exact length after enough zero input has been fed to flush the delayed samples out.
struct BlockResampler {
    /// The resampler, with a fixed input chunk of `chunk_frames`.
    inner: Async<f32>,
    /// Channel count.
    channels: usize,
    /// Samples per channel in one input chunk.
    chunk_frames: usize,
    /// The input sample rate, Hz.
    rate: u32,
    /// Input that does not fill a chunk yet.
    pending: Vec<f32>,
    /// Leading output frames still to drop: the filter delay.
    skip: usize,
    /// Input frames received.
    input_frames: u64,
    /// Output frames passed to the sink.
    output_frames: u64,
}

impl BlockResampler {
    /// A resampler from `rate`, or `None` when `rate` is already the target.
    fn for_rate(rate: u32, channels: u16) -> Result<Option<Self>, String> {
        if rate == OPUS_TARGET_SAMPLE_RATE {
            return Ok(None);
        }
        if rate == 0 {
            return Err("sample rate is zero".to_string());
        }
        let params = SincInterpolationParameters {
            sinc_len: 256,
            f_cutoff: Some(0.95),
            interpolation: SincInterpolationType::Linear,
            oversampling_factor: 256,
            window: WindowFunction::BlackmanHarris2,
        };
        let channels = channels as usize;
        // At most a second of audio. A header may state any rate, and the resampler allocates a
        // chunk, so a rate above the target does not enlarge it.
        let chunk_frames = rate.min(OPUS_TARGET_SAMPLE_RATE) as usize;
        let inner = Async::new_sinc(
            OPUS_TARGET_SAMPLE_RATE as f64 / rate as f64,
            2.0,
            &params,
            chunk_frames,
            channels,
            FixedAsync::Input,
        )
        .map_err(|e| e.to_string())?;
        let skip = inner.output_delay();
        Ok(Some(Self {
            inner,
            channels,
            chunk_frames,
            rate,
            pending: Vec::new(),
            skip,
            input_frames: 0,
            output_frames: 0,
        }))
    }

    /// Adds `samples` and passes every full chunk's output to `sink`.
    fn push(
        &mut self,
        samples: &[f32],
        sink: &mut dyn FnMut(&[f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        self.pending.extend_from_slice(samples);
        self.input_frames += (samples.len() / self.channels) as u64;
        let chunk = self.chunk_frames * self.channels;
        let mut used = 0;
        while self.pending.len() - used >= chunk {
            let out = resample(
                &mut self.inner,
                &self.pending[used..used + chunk],
                self.channels,
                None,
            )?;
            self.emit(out, u64::MAX, sink)?;
            used += chunk;
        }
        self.pending.drain(..used);
        Ok(())
    }

    /// Passes the output of the last, partial chunk to `sink`, then as many frames of the filter's
    /// tail as bring the output to its exact length.
    fn flush(&mut self, sink: &mut dyn FnMut(&[f32]) -> Result<(), String>) -> Result<(), String> {
        // Integer arithmetic: a floating-point ratio can land a hair above a whole number and round
        // the exact length up by one frame.
        let total = (self.input_frames * OPUS_TARGET_SAMPLE_RATE as u64).div_ceil(self.rate as u64);
        let frames = self.pending.len() / self.channels;
        if frames > 0 {
            let out = resample(&mut self.inner, &self.pending, self.channels, Some(frames))?;
            self.pending.clear();
            self.emit(out, total, sink)?;
        }
        // Each further chunk is all zeros; the filter delay means the last input samples are still
        // inside the filter after the final real chunk.
        let silence = vec![0.0f32; self.chunk_frames * self.channels];
        while self.output_frames < total {
            let out = resample(&mut self.inner, &silence, self.channels, Some(0))?;
            self.emit(out, total, sink)?;
        }
        Ok(())
    }

    /// Drops the filter delay from the front of `out` while any remains, cuts the frames past
    /// `limit` output frames in all, and passes the rest to `sink`.
    fn emit(
        &mut self,
        mut out: Vec<f32>,
        limit: u64,
        sink: &mut dyn FnMut(&[f32]) -> Result<(), String>,
    ) -> Result<(), String> {
        let dropped = self.skip.min(out.len() / self.channels);
        self.skip -= dropped;
        out.drain(..dropped * self.channels);
        let room = limit.saturating_sub(self.output_frames) as usize;
        out.truncate(room.saturating_mul(self.channels));
        self.output_frames += (out.len() / self.channels) as u64;
        sink(&out)
    }
}

/// Runs one input chunk through `resampler`. `partial` is the chunk's length in samples per
/// channel when it is shorter than the resampler's fixed size.
fn resample(
    resampler: &mut Async<f32>,
    input: &[f32],
    channels: usize,
    partial: Option<usize>,
) -> Result<Vec<f32>, String> {
    let adapter = InterleavedSlice::new(input, channels, input.len() / channels)
        .map_err(|e| e.to_string())?;
    let indexing = partial.map(|n| Indexing {
        input_offset: 0,
        output_offset: 0,
        partial_len: Some(n),
        active_channels_mask: None,
    });
    let out = resampler
        .process(&adapter, indexing.as_ref())
        .map_err(|e| e.to_string())?;
    Ok(out.take_data())
}

/// Encodes 48 kHz PCM to 20 ms Opus frames (VBR; 96 kbps stereo, 64 kbps mono).
pub(super) struct FrameEncoder {
    /// The libopus encoder.
    encoder: opus::Encoder,
    /// Channel count, 1 or 2.
    channels: u16,
    /// Interleaved samples that do not fill a frame yet.
    pending: Vec<f32>,
    /// Samples per channel received.
    total_valid: u64,
    /// The encoded frames.
    packets: Vec<Vec<u8>>,
    /// Encoder delay in samples.
    pre_skip: u16,
}

impl FrameEncoder {
    /// An encoder for `channels` (1 or 2).
    pub(super) fn new(channels: u16) -> Result<Self, String> {
        let (mode, bitrate) = if channels >= 2 {
            (opus::Channels::Stereo, 96_000)
        } else {
            (opus::Channels::Mono, 64_000)
        };
        let mut encoder =
            opus::Encoder::new(OPUS_TARGET_SAMPLE_RATE, mode, opus::Application::Audio)
                .map_err(|e| e.to_string())?;
        encoder
            .set_bitrate(opus::Bitrate::Bits(bitrate))
            .map_err(|e| e.to_string())?;
        let pre_skip = encoder
            .get_lookahead()
            .unwrap_or(0)
            .clamp(0, u16::MAX as i32) as u16;
        Ok(Self {
            encoder,
            channels,
            pending: Vec::new(),
            total_valid: 0,
            packets: Vec::new(),
            pre_skip,
        })
    }

    /// Adds interleaved samples and encodes every full frame.
    pub(super) fn push(&mut self, samples: &[f32]) -> Result<(), String> {
        self.total_valid += samples.len() as u64 / self.channels as u64;
        self.pending.extend_from_slice(samples);
        let frame = OPUS_FRAME_SAMPLES as usize * self.channels as usize;
        let mut used = 0;
        while self.pending.len() - used >= frame {
            let packet = encode(&mut self.encoder, &self.pending[used..used + frame])?;
            self.packets.push(packet);
            used += frame;
        }
        self.pending.drain(..used);
        Ok(())
    }

    /// Ends the stream. The last partial frame is padded with silence.
    ///
    /// The encoder emits each sample `pre_skip` samples late, so a decoder that drops `pre_skip`
    /// from the front recovers every valid sample only when the packets cover
    /// `pre_skip + total_valid`. Silent frames are added until they do (RFC 7845 section 4.5,
    /// end-trim by the final granule position; the Opus-in-WebM mapping's `DiscardPadding`).
    pub(super) fn finish(mut self) -> Result<OpusStream, String> {
        if self.total_valid == 0 {
            return Err("nothing to encode".to_string());
        }
        let frame = OPUS_FRAME_SAMPLES as usize * self.channels as usize;
        if !self.pending.is_empty() {
            self.pending.resize(frame, 0.0);
            let packet = encode(&mut self.encoder, &self.pending)?;
            self.packets.push(packet);
        }
        let silence = vec![0.0f32; frame];
        while (self.packets.len() as u64) * OPUS_FRAME_SAMPLES
            < self.pre_skip as u64 + self.total_valid
        {
            let packet = encode(&mut self.encoder, &silence)?;
            self.packets.push(packet);
        }
        Ok(OpusStream {
            packets: self.packets,
            pre_skip: self.pre_skip,
            total_valid: self.total_valid,
        })
    }
}

/// Encodes one full frame.
fn encode(encoder: &mut opus::Encoder, frame: &[f32]) -> Result<Vec<u8>, String> {
    encoder
        .encode_vec_float(frame, 4000)
        .map_err(|e| e.to_string())
}
