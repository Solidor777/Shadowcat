//! Tests of the loudness meter.

use super::*;

/// The BS.1770-4 table of K-weighting coefficients at 48 kHz: `[b0, b1, b2, a1, a2]`.
const SHELF_48K: [f64; 5] = [
    1.535_124_859_586_97,
    -2.691_696_189_406_38,
    1.198_392_810_852_85,
    -1.690_659_293_182_41,
    0.732_480_774_215_85,
];
/// The tabulated high-pass stage at 48 kHz: `[b0, b1, b2, a1, a2]`.
const HIGH_PASS_48K: [f64; 5] = [1.0, -2.0, 1.0, -1.990_047_454_833_98, 0.990_072_250_366_21];

/// A mono-per-channel sine of linear `amplitude` at `hz`, `secs` long, interleaved over `channels`.
fn sine(hz: f64, amplitude: f64, rate: u32, channels: u16, secs: f64) -> Vec<f32> {
    let frames = (f64::from(rate) * secs) as usize;
    let mut out = Vec::with_capacity(frames * usize::from(channels));
    for n in 0..frames {
        let s = (amplitude * (2.0 * PI * hz * n as f64 / f64::from(rate)).sin()) as f32;
        for _ in 0..channels {
            out.push(s);
        }
    }
    out
}

/// Measures `samples` fed as one block.
fn measure(samples: &[f32], rate: u32, channels: u16) -> LoudnessMeter {
    let mut meter = LoudnessMeter::new();
    meter.push(&Block {
        samples,
        channels,
        rate,
    });
    meter
}

#[test]
fn k_weighting_at_48k_equals_the_tabulated_coefficients() {
    for (derived, table) in [
        (coefficients(&shelf_filter(48_000.0)), SHELF_48K),
        (coefficients(&high_pass_filter(48_000.0)), HIGH_PASS_48K),
    ] {
        for (d, t) in derived.iter().zip(table) {
            assert!((d - t).abs() < 1e-5, "derived {d} vs table {t}");
        }
    }
}

#[test]
fn a_calibration_sine_reads_its_nominal_loudness_at_any_rate() {
    // EBU Tech 3341: a stereo 997 Hz sine at -23 dBFS peak reads -23.0 LUFS.
    let amplitude = 10f64.powf(-23.0 / 20.0);
    for rate in [48_000, 44_100, 22_050] {
        let samples = sine(997.0, amplitude, rate, 2, 3.0);
        let lufs = measure(&samples, rate, 2).integrated_lufs().unwrap();
        assert!((lufs + 23.0).abs() < 0.1, "{rate} Hz read {lufs}");
    }
}

#[test]
fn the_relative_gate_ignores_a_quiet_passage() {
    // Three seconds at -23 LUFS then three at -50 LUFS: the quiet half is more than 10 LU under
    // the mean and does not pull the reading down. Blocks straddling the join keep the reading
    // within half a unit of the loud half.
    let mut samples = sine(997.0, 10f64.powf(-23.0 / 20.0), 48_000, 2, 3.0);
    samples.extend(sine(997.0, 10f64.powf(-50.0 / 20.0), 48_000, 2, 3.0));
    let lufs = measure(&samples, 48_000, 2).integrated_lufs().unwrap();
    assert!((lufs + 23.0).abs() < 0.5, "read {lufs}");
}

#[test]
fn silence_and_a_sound_shorter_than_one_block_cannot_be_measured() {
    assert_eq!(measure(&vec![0.0; 96_000], 48_000, 2).correction_db(), None);
    let short = sine(997.0, 0.1, 48_000, 1, 0.3);
    assert_eq!(measure(&short, 48_000, 1).correction_db(), None);
}

#[test]
fn a_quiet_sound_is_boosted_and_a_loud_one_is_cut_to_the_target() {
    let quiet = sine(997.0, 10f64.powf(-30.0 / 20.0), 48_000, 2, 3.0);
    let boost = measure(&quiet, 48_000, 2).correction_db().unwrap();
    assert!((boost - 14.0).abs() < 0.2, "boost {boost}");
    let loud = sine(997.0, 10f64.powf(-6.0 / 20.0), 48_000, 2, 3.0);
    let cut = measure(&loud, 48_000, 2).correction_db().unwrap();
    assert!(cut < -9.0 && cut > -11.0, "cut {cut}");
}

#[test]
fn a_boost_never_pushes_the_peak_past_the_ceiling() {
    // Mostly quiet with one sharp spike: the loudness wants +20 dB, the peak allows far less.
    let mut samples = sine(997.0, 10f64.powf(-36.0 / 20.0), 48_000, 1, 3.0);
    samples[1000] = 0.5;
    let meter = measure(&samples, 48_000, 1);
    let gain = meter.correction_db().unwrap();
    let boosted_peak_db = 20.0 * 0.5f64.log10() + gain;
    assert!(
        boosted_peak_db <= PEAK_CEILING_DBFS + 1e-9,
        "peak {boosted_peak_db} dBFS"
    );
    assert!(gain > 0.0 && gain < 20.0, "gain {gain}");
}

#[test]
fn a_mono_file_reads_as_loud_as_the_same_samples_on_two_equal_channels() {
    let mono = sine(997.0, 10f64.powf(-23.0 / 20.0), 48_000, 1, 3.0);
    let stereo = sine(997.0, 10f64.powf(-23.0 / 20.0), 48_000, 2, 3.0);
    let mono_lufs = measure(&mono, 48_000, 1).integrated_lufs().unwrap();
    let stereo_lufs = measure(&stereo, 48_000, 2).integrated_lufs().unwrap();
    assert!(
        (mono_lufs - stereo_lufs).abs() < 1e-6,
        "mono {mono_lufs} vs stereo {stereo_lufs}"
    );
}

#[test]
fn a_cut_is_not_limited_by_the_peak() {
    assert_eq!(correction_for(-6.0, 1.0), TARGET_LUFS + 6.0);
}
