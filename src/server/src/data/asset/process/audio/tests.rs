use super::*;

/// A synthesized 440 Hz sine WAV, `secs` long, mono 44100 Hz 16-bit PCM — the RIFF/WAVE
/// header is built by hand (no `hound` dev-dependency: ~30 lines once, zero new crates).
fn synth_wav_440hz(secs: f64) -> Vec<u8> {
    synth_wav_440hz_at(44_100, secs)
}

/// `synth_wav_440hz` at an explicit sample rate (a 48 kHz source skips the resampler).
pub(crate) fn synth_wav_440hz_at(sample_rate: u32, secs: f64) -> Vec<u8> {
    synth_wav_sine(sample_rate, 1, secs)
}

/// A full-scale 440 Hz sine WAV with `channels` identical channels at `rate` Hz, `secs` long,
/// 16-bit PCM. The one builder of the tone fixtures.
fn synth_wav_sine(rate: u32, channels: u16, secs: f64) -> Vec<u8> {
    let n = (rate as f64 * secs).round() as u32;
    let mut pcm = Vec::with_capacity(n as usize * channels as usize * 2);
    for i in 0..n {
        let sample = (i as f64 / rate as f64 * 440.0 * std::f64::consts::TAU).sin();
        let value = ((sample * i16::MAX as f64) as i16).to_le_bytes();
        for _ in 0..channels {
            pcm.extend_from_slice(&value);
        }
    }
    let data_len = pcm.len() as u32;
    let mut wav = Vec::new();
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&rate.to_le_bytes());
    wav.extend_from_slice(&(rate * channels as u32 * 2).to_le_bytes()); // byte rate
    wav.extend_from_slice(&(channels * 2).to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes()); // bits per sample
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(&pcm);
    wav
}

/// Probe `path`'s container via symphonia and count the default audio track's packets (no
/// packet DECODE — container validity is what the round-trip asserts; the encoded Opus frames
/// were produced by libopus below, so a container symphonia can walk end to end is a container
/// any browser's demuxer also walks).
fn probe_packet_count(path: &Path) -> usize {
    use symphonia::core::formats::probe::Hint;
    use symphonia::core::formats::{FormatOptions, TrackType};
    use symphonia::core::io::MediaSourceStream;
    use symphonia::core::meta::MetadataOptions;

    let file = std::fs::File::open(path).unwrap();
    let mss = MediaSourceStream::new(Box::new(file), Default::default());
    let mut format = symphonia::default::get_probe()
        .probe(
            &Hint::new(),
            mss,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .unwrap();
    let track_id = format.default_track(TrackType::Audio).unwrap().id;
    let mut count = 0;
    loop {
        match format.next_packet() {
            Ok(Some(packet)) => {
                if packet.track_id == track_id {
                    count += 1;
                }
            }
            Ok(None) => break,
            Err(e) => panic!("container walk failed: {e}"),
        }
    }
    count
}

#[test]
fn a_two_second_wav_with_both_containers_produces_valid_ogg_and_webm_siblings() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_440hz(2.0);
    std::fs::write(&staged, &wav).unwrap();
    let processed = process_staged_audio(
        &staged,
        "audio/wav",
        wav.len() as i64,
        AudioContainers::Both,
    )
    .unwrap();
    assert!(!processed.converted); // canonical stays untouched — the Opus derivatives are siblings
    assert_eq!(processed.content_type, "audio/wav");
    let duration_ms = processed.meta.duration_ms.unwrap();
    assert!(
        (duration_ms - 2000).abs() <= 50,
        "expected ~2000ms, got {duration_ms}"
    );
    assert_eq!(processed.meta.sample_rate, Some(44_100));

    let ogg_sibling = with_suffix(&staged, OPUS_SUFFIX);
    let webm_sibling = with_suffix(&staged, WEBM_SUFFIX);
    assert!(ogg_sibling.exists());
    assert!(webm_sibling.exists());
    assert_eq!(&std::fs::read(&ogg_sibling).unwrap()[0..4], b"OggS"); // Ogg page magic
    assert_eq!(
        &std::fs::read(&webm_sibling).unwrap()[0..4],
        b"\x1A\x45\xDF\xA3"
    ); // EBML magic

    // Round-trip: symphonia's own probe walks BOTH containers end to end and finds ~100 audio
    // frames (2 s at 20 ms per frame; the Ogg count excludes the two header packets).
    let ogg_packets = probe_packet_count(&ogg_sibling);
    let webm_packets = probe_packet_count(&webm_sibling);
    assert!(
        (ogg_packets as i64 - 100).abs() <= 2,
        "ogg packets: {ogg_packets}"
    );
    assert!(
        (webm_packets as i64 - 100).abs() <= 2,
        "webm packets: {webm_packets}"
    );
}

#[test]
fn the_ogg_selection_emits_only_the_ogg_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_440hz(0.5);
    std::fs::write(&staged, &wav).unwrap();
    process_staged_audio(&staged, "audio/wav", wav.len() as i64, AudioContainers::Ogg).unwrap();
    assert!(with_suffix(&staged, OPUS_SUFFIX).exists());
    assert!(!with_suffix(&staged, WEBM_SUFFIX).exists());
}

#[test]
fn the_webm_selection_emits_only_the_webm_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_440hz(0.5);
    std::fs::write(&staged, &wav).unwrap();
    process_staged_audio(
        &staged,
        "audio/wav",
        wav.len() as i64,
        AudioContainers::WebM,
    )
    .unwrap();
    assert!(!with_suffix(&staged, OPUS_SUFFIX).exists());
    assert!(with_suffix(&staged, WEBM_SUFFIX).exists());
}

/// The message a refused upload carries.
fn refusal(result: Result<Processed, AssetError>) -> String {
    match result {
        Err(AssetError::Rejected(message)) => message,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[test]
fn a_malformed_file_is_refused_and_leaves_no_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    std::fs::write(&staged, b"not audio at all!!").unwrap();
    let message = refusal(process_staged_audio(
        &staged,
        "audio/wav",
        18,
        AudioContainers::Both,
    ));
    assert!(message.contains("damaged"), "{message}");
    assert!(!with_suffix(&staged, OPUS_SUFFIX).exists());
    assert!(!with_suffix(&staged, WEBM_SUFFIX).exists());
}

/// A sound too short to have a whole millisecond of length is refused with a message that names the
/// length, and leaves no sibling: a stored sound always has a length the server can wait out.
#[test]
fn a_sound_whose_length_cannot_be_read_is_refused_and_leaves_no_sibling() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    // One sample at 8 kHz is 0.125 ms, which rounds to a length of 0 ms.
    let wav = synth_wav_sine(8_000, 1, 0.000_125);
    std::fs::write(&staged, &wav).unwrap();
    let message = refusal(process_staged_audio(
        &staged,
        "audio/wav",
        wav.len() as i64,
        AudioContainers::Both,
    ));
    assert!(message.contains("length"), "{message}");
    assert!(!with_suffix(&staged, OPUS_SUFFIX).exists());
    assert!(!with_suffix(&staged, WEBM_SUFFIX).exists());
}

/// Parse the `TrackType` (0x83) value out of the emitted WebM's TrackEntry, scanning only the
/// bytes before the first Cluster (payload bytes could alias the id). Element sizes are EBML
/// vints; this writer only ever emits 1-byte sizes, so the parse stays that narrow.
fn webm_track_type(bytes: &[u8]) -> Option<u64> {
    let cluster_off = bytes
        .windows(4)
        .position(|w| w == [0x1F, 0x43, 0xB6, 0x75])
        .unwrap_or(bytes.len());
    let head = &bytes[..cluster_off];
    let pos = head.iter().position(|&b| b == 0x83)?;
    let size_byte = *head.get(pos + 1)?;
    let size = if size_byte >= 0x80 {
        (size_byte & 0x7F) as usize
    } else {
        return None; // longer vint than this writer ever emits
    };
    let start = pos + 2;
    let mut value = 0u64;
    for &b in head.get(start..start + size)? {
        value = (value << 8) | b as u64;
    }
    Some(value)
}

/// Parse the granule position (8-byte LE at page offset 6) of the LAST Ogg page in `bytes`.
fn ogg_last_granule(bytes: &[u8]) -> Option<u64> {
    let pos = bytes.windows(4).rposition(|w| w == b"OggS")?;
    let g = bytes.get(pos + 6..pos + 14)?;
    Some(u64::from_le_bytes(g.try_into().ok()?))
}

/// Parse the pre-skip (u16 LE at offset 8 of the OpusHead payload) out of the Ogg file's
/// first packet.
fn ogg_head_pre_skip(bytes: &[u8]) -> Option<u16> {
    let pos = bytes.windows(8).position(|w| w == b"OpusHead")?;
    Some(u16::from_le_bytes(
        bytes.get(pos + 10..pos + 12)?.try_into().ok()?,
    ))
}

#[test]
fn the_webm_derivative_marks_its_track_as_audio_not_video() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_440hz(0.5);
    std::fs::write(&staged, &wav).unwrap();
    process_staged_audio(
        &staged,
        "audio/wav",
        wav.len() as i64,
        AudioContainers::WebM,
    )
    .unwrap();
    let bytes = std::fs::read(with_suffix(&staged, WEBM_SUFFIX)).unwrap();
    // Matroska TrackType 2 is audio; 1 is video. A strict demuxer (WebKit's included) keys
    // the decode pipeline off this element.
    assert_eq!(webm_track_type(&bytes), Some(2));
}

#[test]
fn the_ogg_final_granule_trims_the_zero_padding_of_the_last_frame() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    // 1.005 s at 48 kHz = 48240 valid samples = 50 full 960-sample frames + 240 — the padded
    // cumulative (51 × 960 = 48960) must NOT be the final granule.
    let wav = synth_wav_440hz_at(48_000, 1.005);
    std::fs::write(&staged, &wav).unwrap();
    process_staged_audio(&staged, "audio/wav", wav.len() as i64, AudioContainers::Ogg).unwrap();
    let bytes = std::fs::read(with_suffix(&staged, OPUS_SUFFIX)).unwrap();
    let pre_skip = ogg_head_pre_skip(&bytes).expect("OpusHead present");
    let final_granule = ogg_last_granule(&bytes).expect("an Ogg page exists");
    assert_eq!(final_granule, pre_skip as u64 + 48_240);
    assert!(final_granule < 51 * 960, "no padded granule");
}

/// A synthesized 5.1 WAV (6 channels, 44100 Hz, 16-bit PCM): every channel carries a distinct
/// constant level, so a misread channel count or a mismatched interleave would change the
/// decoded length or panic outright.
fn synth_wav_6ch(secs: f64) -> Vec<u8> {
    let sample_rate = 44_100u32;
    let channels = 6u16;
    let frames = (sample_rate as f64 * secs).round() as u32;
    let mut pcm = Vec::with_capacity(frames as usize * channels as usize * 2);
    for _ in 0..frames {
        for c in 0..channels {
            let level = ((c as i32 + 1) * 1000) as i16;
            pcm.extend_from_slice(&level.to_le_bytes());
        }
    }
    let mut wav = Vec::new();
    let data_len = pcm.len() as u32;
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&channels.to_le_bytes());
    wav.extend_from_slice(&sample_rate.to_le_bytes());
    wav.extend_from_slice(&(sample_rate * channels as u32 * 2).to_le_bytes());
    wav.extend_from_slice(&(channels * 2).to_le_bytes()); // block align
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.extend_from_slice(&pcm);
    wav
}

#[test]
fn a_five_point_one_wav_downmixes_to_stereo_instead_of_rejecting() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_6ch(0.5);
    std::fs::write(&staged, &wav).unwrap();
    let processed = process_staged_audio(
        &staged,
        "audio/wav",
        wav.len() as i64,
        AudioContainers::Both,
    )
    .unwrap();
    // Never-reject posture: a >2-channel source transcodes (documented fold-down), it does
    // NOT fall back to pass-through and it cannot panic.
    assert!(processed.meta.conversion_note.is_none());
    let duration_ms = processed.meta.duration_ms.unwrap();
    assert!(
        (duration_ms - 500).abs() <= 60,
        "expected ~500ms, got {duration_ms}"
    );
    assert!(with_suffix(&staged, OPUS_SUFFIX).exists());
}

/// The Opus siblings of a 2 s, 48 kHz tone, as `(suffix, bytes)`.
fn opus_files() -> Vec<(&'static str, Vec<u8>)> {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source");
    std::fs::write(&source, synth_wav_440hz_at(48_000, 2.0)).unwrap();
    process_staged_audio(&source, "audio/wav", 1, AudioContainers::Both).unwrap();
    [OPUS_SUFFIX, WEBM_SUFFIX]
        .map(|s| (s, std::fs::read(with_suffix(&source, s)).unwrap()))
        .into()
}

/// The decoded samples of `bytes`, with the channel count of the last block.
fn decoded(bytes: &[u8]) -> (Vec<f32>, u16) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("file");
    std::fs::write(&path, bytes).unwrap();
    let mut samples = Vec::new();
    let mut channels = 0;
    pcm::read_pcm(&path, &mut |block| {
        samples.extend_from_slice(block.samples);
        channels = block.channels;
        Ok(())
    })
    .unwrap();
    (samples, channels)
}

/// symphonia has no Opus decoder, so this path runs on libopus. The tone must come back at its own
/// position: a wrong encoder delay shifts it and leaves a large difference.
#[test]
fn an_opus_upload_is_converted_and_keeps_its_samples() {
    for (suffix, bytes) in opus_files() {
        let (samples, channels) = decoded(&bytes);
        assert_eq!(channels, 1, "{suffix}");
        // Ogg carries the exact end; the WebM reader does not report the last frame's padding.
        let spare = if suffix == OPUS_SUFFIX { 0 } else { 2 * 960 };
        assert!(
            (96_000..=96_000 + spare).contains(&samples.len()),
            "{suffix}: {} samples",
            samples.len()
        );
        let worst = (4_800..91_200)
            .map(|i| {
                let t = i as f64 / 48_000.0;
                (samples[i] - (t * 440.0 * std::f64::consts::TAU).sin() as f32).abs()
            })
            .fold(0.0f32, f32::max);
        assert!(worst < 0.1, "{suffix}: largest difference {worst}");

        let dir = tempfile::tempdir().unwrap();
        let staged = dir.path().join("upload");
        std::fs::write(&staged, &bytes).unwrap();
        let processed =
            process_staged_audio(&staged, "audio/ogg", 1, AudioContainers::Both).unwrap();
        assert_eq!(processed.meta.conversion_note, None, "{suffix}");
        assert!(with_suffix(&staged, OPUS_SUFFIX).exists());
        assert!(with_suffix(&staged, WEBM_SUFFIX).exists());
        assert_eq!(std::fs::read(&staged).unwrap(), bytes);
    }
}

/// Two Ogg files joined end to end are one valid chained file.
#[test]
fn a_chained_ogg_is_read_to_its_end() {
    let (_, ogg) = opus_files().remove(0);
    let (samples, _) = decoded(&[ogg.clone(), ogg].concat());
    assert_eq!(samples.len(), 2 * 96_000);
}

/// The parts of a chained file may differ in rate and channel count.
#[test]
fn the_encoder_follows_a_change_of_rate_and_channels() {
    let mut encoder = encode::Encoder::new(&pcm::Block {
        samples: &[],
        channels: 1,
        rate: 24_000,
    })
    .unwrap();
    for (len, channels, rate) in [(24_000, 1, 24_000), (96_000, 2, 48_000)] {
        encoder
            .push(&pcm::Block {
                samples: &vec![0.1; len],
                channels,
                rate,
            })
            .unwrap();
    }
    let out = encoder.finish().unwrap();
    assert_eq!((out.channels, out.duration_ms()), (1, 2_000));
    // The resampler's own output for 24 000 samples is within its filter length of 48 000.
    assert!(
        out.stream.total_valid.abs_diff(96_000) < 600,
        "{}",
        out.stream.total_valid
    );
}

/// The whole length is converted whatever it is. The source is 31 minutes of one repeated Opus
/// packet of silence, so the file is small and needs no resampling.
#[test]
fn a_file_longer_than_thirty_minutes_is_converted() {
    let mut silence = encode::FrameEncoder::new(1).unwrap();
    silence.push(&[0.0; OPUS_FRAME_SAMPLES as usize]).unwrap();
    let mut stream = silence.finish().unwrap();
    let secs = 31 * 60;
    stream.total_valid = secs * u64::from(OPUS_TARGET_SAMPLE_RATE);
    let count = (stream.total_valid + u64::from(stream.pre_skip)).div_ceil(OPUS_FRAME_SAMPLES);
    stream.packets = vec![stream.packets[0].clone(); count as usize];
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    std::fs::write(
        &staged,
        mux_ogg(&stream, 1, OPUS_TARGET_SAMPLE_RATE).unwrap(),
    )
    .unwrap();

    let processed = process_staged_audio(&staged, "audio/ogg", 1, AudioContainers::Ogg).unwrap();
    assert_eq!(processed.meta.duration_ms, Some(secs as i64 * 1000));
    assert!(with_suffix(&staged, OPUS_SUFFIX).exists());
}

/// An MP3 of `frames` silent frames (MPEG-1 Layer III, 128 kbps, 44.1 kHz stereo) after an ID3v2
/// tag of `tag_bytes` bytes, which is where cover art is stored.
fn mp3_with_tag(tag_bytes: u32, frames: usize) -> Vec<u8> {
    let mut bytes = b"ID3\x03\x00\x00".to_vec();
    // The tag states its size in four bytes of seven bits.
    bytes.extend([21, 14, 7, 0].map(|shift| (tag_bytes >> shift) as u8 & 0x7F));
    bytes.resize(bytes.len() + tag_bytes as usize, 0);
    for _ in 0..frames {
        bytes.extend([0xFF, 0xFB, 0x90, 0x00]);
        bytes.resize(bytes.len() + 413, 0);
    }
    bytes
}

/// An AIFF (big-endian PCM) of half a second of mono silence at 48 kHz.
fn aiff() -> Vec<u8> {
    let data = vec![0u8; 48_000];
    let mut bytes = b"FORM".to_vec();
    bytes.extend((4 + 26 + 16 + data.len() as u32).to_be_bytes());
    bytes.extend(b"AIFFCOMM\x00\x00\x00\x12\x00\x01");
    bytes.extend(24_000u32.to_be_bytes());
    // 16 bits per sample, then the rate as an 80-bit float.
    bytes.extend([0, 16, 0x40, 0x0E, 0xBB, 0x80, 0, 0, 0, 0, 0, 0]);
    bytes.extend(b"SSND");
    bytes.extend((8 + data.len() as u32).to_be_bytes());
    bytes.extend([0; 8]);
    bytes.extend(data);
    bytes
}

#[test]
fn an_mp3_with_large_cover_art_and_an_aiff_are_converted() {
    let dir = tempfile::tempdir().unwrap();
    for (name, bytes, about_ms) in [
        ("mp3", mp3_with_tag(1_500_000, 40), 1_045),
        ("aiff", aiff(), 500),
    ] {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        let t = transcode(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(
            (t.duration_ms() - about_ms).abs() < 60,
            "{name}: {}",
            t.duration_ms()
        );
    }
}

/// Import measures the sound and stores the correction beside the asset: a full-scale sine is far
/// louder than the shared target, so it is cut; a clip shorter than one gating block is stored as
/// 0 dB. The staged file is left as uploaded.
#[test]
fn import_stores_the_loudness_correction_and_leaves_the_file_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_440hz(2.0);
    std::fs::write(&staged, &wav).unwrap();
    let processed =
        process_staged_audio(&staged, "audio/wav", wav.len() as i64, AudioContainers::Ogg).unwrap();
    let gain = processed.meta.loudness_gain_db.expect("measured on import");
    assert!(
        gain < -8.0 && gain > -16.0,
        "full-scale sine cut by {gain} dB"
    );
    assert_eq!(std::fs::read(&staged).unwrap(), wav);

    let short = dir.path().join("short");
    let wav = synth_wav_440hz(0.2);
    std::fs::write(&short, &wav).unwrap();
    let processed =
        process_staged_audio(&short, "audio/wav", wav.len() as i64, AudioContainers::Ogg).unwrap();
    assert_eq!(processed.meta.loudness_gain_db, Some(0.0));
}

/// Converts a synthesized sine and decodes its Ogg sibling back to its first channel at 48 kHz,
/// with the encoder delay and end padding removed as a player removes them. Returns the decoded
/// samples and the `duration_ms` the asset row records.
fn convert_and_decode(rate: u32, channels: u16, secs: f64) -> (Vec<f32>, i64) {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("upload");
    let wav = synth_wav_sine(rate, channels, secs);
    std::fs::write(&staged, &wav).unwrap();
    let processed =
        process_staged_audio(&staged, "audio/wav", wav.len() as i64, AudioContainers::Ogg).unwrap();
    let mut decoded = Vec::new();
    pcm::read_pcm(&with_suffix(&staged, OPUS_SUFFIX), &mut |block| {
        decoded.extend(block.samples.chunks(block.channels as usize).map(|f| f[0]));
        Ok(())
    })
    .unwrap();
    (decoded, processed.meta.duration_ms.unwrap())
}

#[test]
fn a_converted_sound_decodes_to_the_length_of_its_original() {
    // Rates the server accepts: a low one, two that need a fractional ratio, and a high one; mono and stereo;
    // shorter than one resampler chunk and several chunks.
    for rate in [8_000u32, 22_050, 44_100, 96_000] {
        for channels in [1u16, 2] {
            for secs in [0.05, 2.5] {
                let (decoded, duration_ms) = convert_and_decode(rate, channels, secs);
                let source_frames = (rate as f64 * secs).round() as u64;
                // The exact length at 48 kHz of `source_frames` source frames, rounded up to a
                // whole sample.
                let expected = (source_frames * 48_000).div_ceil(rate as u64) as i64;
                assert_eq!(
                    decoded.len() as i64,
                    expected,
                    "{rate} Hz, {channels} ch, {secs} s: decoded {} samples",
                    decoded.len()
                );
                assert_eq!(duration_ms, (secs * 1000.0).round() as i64);
            }
        }
    }
}

#[test]
fn a_resampled_sound_starts_where_its_original_starts() {
    for rate in [22_050u32, 44_100] {
        let (decoded, _) = convert_and_decode(rate, 1, 1.5);
        // Compares against the ideal 48 kHz sine over the interior; the first and last 480
        // samples are left out because the codec's own edge behaviour sits there. A start shifted
        // by the resampler's delay would put the tone a large fraction of a cycle out of phase.
        let mut squared_error = 0.0f64;
        let interior = 480..decoded.len() - 480;
        for i in interior.clone() {
            let ideal = (i as f64 / 48_000.0 * 440.0 * std::f64::consts::TAU).sin();
            squared_error += (decoded[i] as f64 - ideal).powi(2);
        }
        let rms = (squared_error / interior.len() as f64).sqrt();
        assert!(rms < 0.04, "{rate} Hz: rms error {rms}");
    }
}

/// A sound is stored only when every packet of it decodes: an MP3 made by an ordinary encoder that
/// lost a frame, so that the next one refers to audio that is gone, is refused, and the same file
/// whole is converted.
#[test]
fn a_sound_with_a_damaged_packet_is_refused_and_a_whole_one_is_converted() {
    const MP3: &[u8] = include_bytes!("../../../../../tests/fixtures/uploads/tone.mp3");
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("whole");
    std::fs::write(&staged, MP3).unwrap();
    process_staged_audio(
        &staged,
        "audio/mpeg",
        MP3.len() as i64,
        AudioContainers::Both,
    )
    .unwrap();

    // The sync words (an 0xFF byte then three set bits) of the frames; the tenth frame is dropped.
    let syncs: Vec<usize> = (0..MP3.len() - 1)
        .filter(|&i| MP3[i] == 0xFF && (MP3[i + 1] & 0xE0) == 0xE0)
        .collect();
    let damaged = [&MP3[..syncs[10]], &MP3[syncs[11]..]].concat();
    let staged = dir.path().join("damaged");
    std::fs::write(&staged, &damaged).unwrap();
    let message = refusal(process_staged_audio(
        &staged,
        "audio/mpeg",
        damaged.len() as i64,
        AudioContainers::Both,
    ));
    assert!(message.contains("damaged"), "{message}");
    assert!(!with_suffix(&staged, OPUS_SUFFIX).exists());
}

/// A converted sound is read back before it is stored: both siblings of a real conversion read
/// back whole, a WebM cut short is refused, and an Ogg that holds its headers and no audio is
/// refused.
#[test]
fn a_converted_sound_is_read_back_and_a_damaged_one_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("source");
    std::fs::write(&staged, synth_wav_440hz(1.0)).unwrap();
    let transcoded = transcode(&staged).unwrap();
    let ogg = mux(&transcoded, OPUS_SUFFIX).unwrap();
    let webm = mux(&transcoded, WEBM_SUFFIX).unwrap();
    let write = |name: &str, bytes: &[u8]| {
        let path = dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    };

    check_made_sound(&write("whole.opus.ogg", &ogg)).unwrap();
    check_made_sound(&write("whole.opus.webm", &webm)).unwrap();

    let pages: Vec<usize> = (0..ogg.len() - 4)
        .filter(|&i| &ogg[i..i + 4] == b"OggS")
        .collect();
    let headers_only = write("headers.opus.ogg", &ogg[..pages[2]]);
    assert!(check_made_sound(&headers_only).is_err());
    let cut = write("cut.opus.webm", &webm[..webm.len() * 2 / 3]);
    assert!(check_made_sound(&cut).is_err());
}

/// CRC-8 (polynomial 0x07, initial value 0) over `bytes`: the checksum of a FLAC frame header
/// (RFC 9639 section 9.1.8).
fn flac_crc8(bytes: &[u8]) -> u8 {
    bytes.iter().fold(0u8, |mut crc, byte| {
        crc ^= byte;
        for _ in 0..8 {
            crc = if crc & 0x80 != 0 {
                (crc << 1) ^ 0x07
            } else {
                crc << 1
            };
        }
        crc
    })
}

/// CRC-16 (polynomial 0x8005, initial value 0) over `bytes`: the checksum of a whole FLAC frame
/// (RFC 9639 section 9.3).
fn flac_crc16(bytes: &[u8]) -> u16 {
    bytes.iter().fold(0u16, |mut crc, byte| {
        crc ^= u16::from(*byte) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 {
                (crc << 1) ^ 0x8005
            } else {
                crc << 1
            };
        }
        crc
    })
}

/// A mono 44100 Hz 16-bit FLAC of `frames` frames of 4096 samples each, a 440 Hz sine stored as
/// verbatim subframes, with a valid CRC-8 on every frame header and CRC-16 on every frame. Returns
/// the file and the byte offset of the first sample byte of each frame.
fn synth_flac(frames: usize) -> (Vec<u8>, Vec<usize>) {
    synth_flac_with_total(frames, true)
}

/// `synth_flac`, with the STREAMINFO total sample count left at 0 (unknown) when `known_total` is
/// false.
fn synth_flac_with_total(frames: usize, known_total: bool) -> (Vec<u8>, Vec<usize>) {
    const BLOCK: usize = 4096;
    let total = if known_total {
        (frames * BLOCK) as u64
    } else {
        0
    };
    let mut flac = b"fLaC".to_vec();
    // STREAMINFO: last metadata block, type 0, 34 bytes.
    flac.extend_from_slice(&[0x80, 0, 0, 34]);
    flac.extend_from_slice(&(BLOCK as u16).to_be_bytes());
    flac.extend_from_slice(&(BLOCK as u16).to_be_bytes());
    flac.extend_from_slice(&[0; 6]); // frame sizes unknown
    let packed: u64 = (44_100u64 << 44) | (15 << 36) | total; // rate, 1 channel - 1 = 0, 16 bits - 1
    flac.extend_from_slice(&packed.to_be_bytes());
    flac.extend_from_slice(&[0; 16]); // MD5 unknown
    let mut sample_starts = Vec::new();
    for n in 0..frames {
        let mut frame = vec![0xFF, 0xF8, 0xC9, 0x08, n as u8];
        frame.push(flac_crc8(&frame));
        frame.push(0x02); // verbatim subframe, no wasted bits
        sample_starts.push(flac.len() + frame.len());
        for i in 0..BLOCK {
            let t = (n * BLOCK + i) as f64 / 44_100.0;
            let v = ((t * 440.0 * std::f64::consts::TAU).sin() * 20_000.0) as i16;
            frame.extend_from_slice(&v.to_be_bytes());
        }
        let crc = flac_crc16(&frame);
        frame.extend_from_slice(&crc.to_be_bytes());
        flac.extend_from_slice(&frame);
    }
    (flac, sample_starts)
}

/// A FLAC checks its frame checksums: a whole FLAC is converted, and one with a flipped byte in the
/// audio of a frame (header intact) is refused as damaged, with no sibling left behind.
#[test]
fn a_flac_with_a_damaged_frame_is_refused_and_a_whole_one_is_converted() {
    let (flac, samples) = synth_flac(12);
    let dir = tempfile::tempdir().unwrap();
    let staged = dir.path().join("whole");
    std::fs::write(&staged, &flac).unwrap();
    process_staged_audio(
        &staged,
        "audio/flac",
        flac.len() as i64,
        AudioContainers::Both,
    )
    .unwrap();

    let mut damaged = flac.clone();
    damaged[samples[5] + 100] ^= 0x55;
    let staged = dir.path().join("damaged");
    std::fs::write(&staged, &damaged).unwrap();
    let message = refusal(process_staged_audio(
        &staged,
        "audio/flac",
        damaged.len() as i64,
        AudioContainers::Both,
    ));
    assert!(message.contains("damaged"), "{message}");
    assert!(!with_suffix(&staged, OPUS_SUFFIX).exists());
}

/// A FLAC that states no total sample count is checked against its length: whole it is converted,
/// and with its last frame damaged or cut off it is refused.
#[test]
fn an_unknown_total_flac_with_a_damaged_last_frame_is_refused_and_a_whole_one_is_converted() {
    let (flac, samples) = synth_flac_with_total(12, false);
    let dir = tempfile::tempdir().unwrap();
    let run = |name: &str, bytes: &[u8]| {
        let staged = dir.path().join(name);
        std::fs::write(&staged, bytes).unwrap();
        process_staged_audio(
            &staged,
            "audio/flac",
            bytes.len() as i64,
            AudioContainers::Both,
        )
    };
    run("whole", &flac).unwrap();

    let mut flipped = flac.clone();
    flipped[samples[11] + 100] ^= 0x55;
    let cut = &flac[..flac.len() - 1000];
    let header_only = &flac[..samples[11] - 3];
    for (name, bytes) in [
        ("flipped", &flipped[..]),
        ("cut", cut),
        ("header_only", header_only),
    ] {
        let message = refusal(run(name, bytes));
        assert!(message.contains("damaged"), "{name}: {message}");
    }
}
