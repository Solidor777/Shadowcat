//! This module measures how loud a sound is and derives the gain that brings it to the shared
//! playback loudness.
//!
//! Algorithm: integrated loudness of ITU-R BS.1770-4 (K-weighting, then 400 ms blocks with 75 %
//! overlap, an absolute gate at -70 LKFS and a relative gate 10 LU under the gated mean), the
//! measurement EBU R128 builds on. LKFS and LUFS are the same unit. Chosen over a plain RMS or peak
//! level because it follows perceived loudness, so two sounds that measure alike sound alike.
//! The measurement is written clean-room from the recommendation's published filter and gating
//! definitions. The K-weighting coefficients are derived for the source sample rate with the
//! bilinear transform of the recommendation's analog prototypes, so they hold at any rate; at
//! 48 kHz they equal the recommendation's tabulated values.
//!
//! The file is never changed. The result is a gain in decibels the player applies before any
//! volume slider.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::f64::consts::PI;

use super::pcm::Block;

/// The loudness every sound is brought to, LUFS. -16 LUFS is the level streaming and podcast
/// loudness guidance (AES TD1004.1.15-10) settles on for headphone and speaker playback; the
/// broadcast target of EBU R128, -23 LUFS, would leave a sound at the default 50 % channel volume
/// too quiet to hear over table talk.
pub const TARGET_LUFS: f64 = -16.0;

/// The highest level a boosted sound's peak may reach, dBFS. EBU R128 s1 limits the maximum true
/// peak level to -1 dBTP; the sample peak is checked here, and the 1 dB margin absorbs the
/// inter-sample overshoot a sample-peak reading cannot see.
pub const PEAK_CEILING_DBFS: f64 = -1.0;

/// Length of one gating block, seconds (BS.1770-4 section 2.9, step 4 of the algorithm).
const BLOCK_SECS: f64 = 0.4;
/// Gating blocks advance by a quarter of their length (75 % overlap).
const SUBBLOCKS_PER_BLOCK: usize = 4;
/// The absolute gate, LKFS: blocks quieter than this never count.
const ABSOLUTE_GATE_LKFS: f64 = -70.0;
/// The relative gate: blocks more than this many LU under the absolute-gated mean never count.
const RELATIVE_GATE_LU: f64 = 10.0;
/// The constant of the loudness formula, `L = -0.691 + 10 log10(sum)`.
const LOUDNESS_OFFSET: f64 = -0.691;

/// A second-order filter section, direct form I.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Biquad {
    /// Feed-forward coefficients `b0, b1, b2`.
    b: [f64; 3],
    /// Feedback coefficients `a1, a2` (`a0` is 1).
    a: [f64; 2],
    /// The two previous inputs.
    x: [f64; 2],
    /// The two previous outputs.
    y: [f64; 2],
}

impl Biquad {
    /// Filters one sample.
    fn step(&mut self, input: f64) -> f64 {
        let out = self.b[0] * input + self.b[1] * self.x[0] + self.b[2] * self.x[1]
            - self.a[0] * self.y[0]
            - self.a[1] * self.y[1];
        self.x = [input, self.x[0]];
        self.y = [out, self.y[0]];
        out
    }
}

/// Stage 1 of the K-weighting: the high shelf that models the head's acoustic effect (+4 dB above
/// about 1.7 kHz). Analog prototype parameters from BS.1770-4's derivation.
pub(super) fn shelf_filter(rate: f64) -> Biquad {
    let gain_db = 3.999_843_853_973_347;
    let q = 0.707_175_236_955_419_6;
    let fc = 1_681.974_450_955_533;
    let k = (PI * fc / rate).tan();
    let vh = 10f64.powf(gain_db / 20.0);
    let vb = vh.powf(0.499_666_774_154_541_6);
    let a0 = 1.0 + k / q + k * k;
    Biquad {
        b: [
            (vh + vb * k / q + k * k) / a0,
            2.0 * (k * k - vh) / a0,
            (vh - vb * k / q + k * k) / a0,
        ],
        a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
        x: [0.0; 2],
        y: [0.0; 2],
    }
}

/// Stage 2 of the K-weighting: the revised low-frequency B-curve, a second-order high-pass near
/// 38 Hz.
pub(super) fn high_pass_filter(rate: f64) -> Biquad {
    let q = 0.500_327_037_323_877_3;
    let fc = 38.135_470_876_024_44;
    let k = (PI * fc / rate).tan();
    let a0 = 1.0 + k / q + k * k;
    Biquad {
        b: [1.0, -2.0, 1.0],
        a: [2.0 * (k * k - 1.0) / a0, (1.0 - k / q + k * k) / a0],
        x: [0.0; 2],
        y: [0.0; 2],
    }
}

/// The coefficient triple `[b0, b1, b2, a1, a2]` of a filter, for comparing against the
/// recommendation's table.
#[cfg(test)]
pub(super) fn coefficients(filter: &Biquad) -> [f64; 5] {
    [
        filter.b[0],
        filter.b[1],
        filter.b[2],
        filter.a[0],
        filter.a[1],
    ]
}

/// A streaming loudness meter: feed it decoded blocks, then ask for the correction gain.
pub(super) struct LoudnessMeter {
    /// The format of the first block; blocks of another rate or channel count are skipped, so a
    /// chained file is measured over its first stream.
    format: Option<(u32, u16)>,
    /// The two K-weighting stages for each channel.
    filters: Vec<[Biquad; 2]>,
    /// Samples per channel in one gating sub-block (100 ms).
    sub_len: usize,
    /// Samples per channel taken into the open sub-block.
    sub_fill: usize,
    /// Sum of squared K-weighted samples of the open sub-block, over all channels; a mono file's sum
    /// is counted twice when the sub-block closes (see `push`).
    sub_energy: f64,
    /// The mean-square power of each closed sub-block, summed over channels.
    sub_power: Vec<f64>,
    /// The largest absolute sample seen.
    peak: f32,
}

impl LoudnessMeter {
    /// An empty meter.
    pub(super) fn new() -> Self {
        Self {
            format: None,
            filters: Vec::new(),
            sub_len: 0,
            sub_fill: 0,
            sub_energy: 0.0,
            sub_power: Vec::new(),
            peak: 0.0,
        }
    }

    /// Adds one decoded block. Channels are weighted 1.0 each, which is the recommendation's
    /// weighting for left and right. A mono file is reproduced on both speakers, so it is measured
    /// as two equal channels: its energy is counted twice, which reads 3 dB louder than counting it
    /// once. Source: ITU-R BS.1770-4 sums the weighted mean squares of the left and right channels.
    pub(super) fn push(&mut self, block: &Block) {
        if self.format.is_none() {
            self.format = Some((block.rate, block.channels));
            self.sub_len =
                ((f64::from(block.rate) * BLOCK_SECS) as usize / SUBBLOCKS_PER_BLOCK).max(1);
            self.filters = (0..block.channels)
                .map(|_| {
                    [
                        shelf_filter(f64::from(block.rate)),
                        high_pass_filter(f64::from(block.rate)),
                    ]
                })
                .collect();
        }
        if self.format != Some((block.rate, block.channels)) {
            return;
        }
        let channels = usize::from(block.channels);
        for frame in block.samples.chunks_exact(channels) {
            for (sample, stages) in frame.iter().zip(self.filters.iter_mut()) {
                self.peak = self.peak.max(sample.abs());
                let shelved = stages[0].step(f64::from(*sample));
                let weighted = stages[1].step(shelved);
                self.sub_energy += weighted * weighted;
            }
            self.sub_fill += 1;
            if self.sub_fill == self.sub_len {
                let speakers = if channels == 1 { 2.0 } else { 1.0 };
                self.sub_power
                    .push(speakers * self.sub_energy / self.sub_len as f64);
                self.sub_fill = 0;
                self.sub_energy = 0.0;
            }
        }
    }

    /// The integrated loudness in LUFS, or `None` when no 400 ms block passes the gates (silence,
    /// or a sound shorter than one block).
    pub(super) fn integrated_lufs(&self) -> Option<f64> {
        if self.sub_power.len() < SUBBLOCKS_PER_BLOCK {
            return None;
        }
        let blocks: Vec<f64> = self
            .sub_power
            .windows(SUBBLOCKS_PER_BLOCK)
            .map(|w| w.iter().sum::<f64>() / SUBBLOCKS_PER_BLOCK as f64)
            .collect();
        let lufs = |power: f64| LOUDNESS_OFFSET + 10.0 * power.log10();
        let above_absolute: Vec<f64> = blocks
            .into_iter()
            .filter(|p| *p > 0.0 && lufs(*p) > ABSOLUTE_GATE_LKFS)
            .collect();
        if above_absolute.is_empty() {
            return None;
        }
        let mean = |powers: &[f64]| powers.iter().sum::<f64>() / powers.len() as f64;
        let relative_gate = lufs(mean(&above_absolute)) - RELATIVE_GATE_LU;
        let kept: Vec<f64> = above_absolute
            .into_iter()
            .filter(|p| lufs(*p) > relative_gate)
            .collect();
        Some(lufs(mean(&kept)))
    }

    /// The gain in decibels that brings the sound to `TARGET_LUFS`, or `None` when it cannot be
    /// measured. A boost is capped so the sound's sample peak stays at or under
    /// `PEAK_CEILING_DBFS`; a cut is never limited.
    pub(super) fn correction_db(&self) -> Option<f64> {
        let loudness = self.integrated_lufs()?;
        if self.peak <= 0.0 {
            return None;
        }
        Some(correction_for(loudness, f64::from(self.peak)))
    }
}

/// The correction in decibels for a sound of integrated loudness `lufs` whose largest absolute
/// sample is `peak` (linear, 1.0 = full scale).
pub(super) fn correction_for(lufs: f64, peak: f64) -> f64 {
    let wanted = TARGET_LUFS - lufs;
    if wanted <= 0.0 {
        return wanted;
    }
    let headroom = PEAK_CEILING_DBFS - 20.0 * peak.log10();
    wanted.min(headroom.max(0.0))
}

#[cfg(test)]
mod tests;
