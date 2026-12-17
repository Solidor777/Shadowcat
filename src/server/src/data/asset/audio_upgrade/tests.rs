//! These tests cover `upgrade_audio_derivatives`.
//!
//! They check the database listing that selects only transcoded audio assets, the upgrade of stale
//! assets with a second pass that rewrites nothing, the skip of a failed swap and its completion by
//! the next pass, and the swap's wait on the write barrier.

use std::path::Path;
use std::time::Duration;

use super::*;
use crate::auth::role::ServerRole;
use crate::data::asset::process::audio::{OPUS_SUFFIX, WEBM_SUFFIX};
use crate::data::asset::{Asset, AssetMeta};

/// Where the committed unmarked-layout fixtures live.
const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/legacy-opus");

/// An in-memory repository with one world.
async fn repo_with_world() -> (SqliteRepository, Uuid) {
    let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
    let gm = repo
        .create_user("gm", None, ServerRole::User, 0)
        .await
        .unwrap();
    let world = repo.create_world_owned("W", gm, 0).await.unwrap();
    (repo, world.id)
}

/// Seeds an asset row (version 7, `duration_ms` recorded when `transcoded`) and writes the
/// unmarked-layout siblings of `residue` that `ogg` / `webm` ask for, plus the original WAV when
/// `original`.
async fn seed(
    repo: &SqliteRepository,
    world: Uuid,
    root: &Path,
    residue: usize,
    transcoded: bool,
    (ogg, webm, original): (bool, bool, bool),
) -> Uuid {
    let id = Uuid::new_v4();
    let mut meta = AssetMeta::unprocessed("audio/wav", 0);
    if transcoded {
        meta.duration_ms = Some(250);
        meta.sample_rate = Some(48_000);
    }
    repo.insert_asset(&Asset {
        id,
        world_id: world,
        storage_key: format!("{world}/{id}"),
        original_name: "seeded.wav".into(),
        content_type: "audio/wav".into(),
        byte_size: 0,
        created_by: None,
        modified_at: 0,
        version: 7,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta,
    })
    .await
    .unwrap();
    let dir = root.join(world.to_string());
    std::fs::create_dir_all(&dir).unwrap();
    let canonical = dir.join(id.to_string());
    for (wanted, suffix) in [(ogg, ".opus.ogg"), (webm, ".opus.webm")] {
        if wanted {
            let bytes =
                std::fs::read(Path::new(FIXTURES).join(format!("residue-{residue}{suffix}")))
                    .unwrap();
            std::fs::write(
                crate::data::asset::process::with_suffix(&canonical, suffix),
                bytes,
            )
            .unwrap();
        }
    }
    if original {
        let valid = 12 * 960 + residue;
        let wav = crate::data::asset::process::audio::tests::synth_wav_440hz_at(
            48_000,
            valid as f64 / 48_000.0,
        );
        std::fs::write(&canonical, wav).unwrap();
    }
    id
}

/// The asset's WebM sibling path (`WEBM_SUFFIX`).
fn webm_of(root: &Path, world: Uuid, id: Uuid) -> std::path::PathBuf {
    root.join(world.to_string())
        .join(format!("{id}{WEBM_SUFFIX}"))
}

/// The asset's Ogg sibling path (`OPUS_SUFFIX`).
fn ogg_of(root: &Path, world: Uuid, id: Uuid) -> std::path::PathBuf {
    root.join(world.to_string())
        .join(format!("{id}{OPUS_SUFFIX}"))
}

/// Only assets the audio pipeline transcoded (a recorded duration) are examined.
#[tokio::test]
async fn the_listing_names_only_transcoded_audio_assets() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let audio = seed(&repo, world, root.path(), 648, true, (false, false, false)).await;
    let _other = seed(&repo, world, root.path(), 648, false, (false, false, false)).await;
    let listed = repo.list_transcoded_audio_assets().await.unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].0, audio);
    assert_eq!(listed[0].1, format!("{world}/{audio}"));
}

/// One pass remuxes the asset outside the loss range, re-encodes the one inside it and leaves an
/// asset with no siblings alone; a second pass finds everything current and rewrites nothing; no
/// asset version changes.
#[tokio::test]
async fn a_pass_upgrades_stale_assets_and_a_second_pass_rewrites_nothing() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let outside = seed(&repo, world, root.path(), 648, true, (true, true, true)).await;
    let inside = seed(&repo, world, root.path(), 649, true, (true, true, true)).await;
    let bare = seed(&repo, world, root.path(), 648, true, (false, false, false)).await;
    let barrier = RwLock::new(());

    let first = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!(
        first,
        UpgradeReport {
            examined: 3,
            current: 1,
            remuxed: 1,
            retranscoded: 1,
            ..UpgradeReport::default()
        }
    );
    for id in [outside, inside, bare] {
        assert_eq!(repo.get_asset(id).await.unwrap().unwrap().version, 7);
    }

    let stamp = |id| {
        let m = std::fs::metadata(webm_of(root.path(), world, id)).unwrap();
        (m.len(), m.modified().unwrap())
    };
    let before = (stamp(outside), stamp(inside));
    let second = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!(
        second,
        UpgradeReport {
            examined: 3,
            current: 3,
            ..UpgradeReport::default()
        }
    );
    assert_eq!(
        before,
        (stamp(outside), stamp(inside)),
        "an already-current file is not rewritten"
    );
}

/// Stores `bytes` as an audio asset that was not converted, with its tags, and returns its id.
async fn seed_unconverted(repo: &SqliteRepository, world: Uuid, root: &Path, bytes: &[u8]) -> Uuid {
    seed_unconverted_as(repo, world, root, bytes, "audio/wav").await
}

/// `seed_unconverted` with the content type the row stores.
async fn seed_unconverted_as(
    repo: &SqliteRepository,
    world: Uuid,
    root: &Path,
    bytes: &[u8],
    content_type: &str,
) -> Uuid {
    let id = Uuid::new_v4();
    let mut meta = AssetMeta::unprocessed("audio/wav", bytes.len() as i64);
    meta.conversion_note = Some("decode failed: unsupported codec".into());
    repo.insert_asset(&Asset {
        id,
        world_id: world,
        storage_key: format!("{world}/{id}"),
        original_name: "seeded.wav".into(),
        content_type: content_type.into(),
        byte_size: bytes.len() as i64,
        created_by: None,
        modified_at: 0,
        version: 7,
        folder_id: None,
        tags: vec![],
        derived_tags: vec![],
        meta,
    })
    .await
    .unwrap();
    repo.refresh_derived_tags(id).await.unwrap();
    let dir = root.join(world.to_string());
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join(id.to_string()), bytes).unwrap();
    id
}

/// Stored audio without a conversion gets its siblings, length and tags; a file that cannot be
/// converted keeps its bytes and its tag, and the next pass leaves the converted one alone.
#[tokio::test]
async fn a_pass_converts_unconverted_audio_and_keeps_a_file_it_cannot_convert() {
    let untranscoded = "audio:untranscoded".to_string();
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let wav = crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 0.5);
    let good = seed_unconverted(&repo, world, root.path(), &wav).await;
    let bad = seed_unconverted(&repo, world, root.path(), b"not audio").await;
    let before = repo.get_asset(good).await.unwrap().unwrap();
    assert!(before.derived_tags.contains(&untranscoded));
    let barrier = RwLock::new(());

    let first = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!((first.converted, first.failed), (1, 1));

    let asset = repo.get_asset(good).await.unwrap().unwrap();
    assert_eq!(asset.version, 7);
    assert_eq!(asset.meta.conversion_note, None);
    assert_eq!(asset.meta.duration_ms, Some(500));
    assert_eq!(asset.meta.sample_rate, Some(48_000));
    assert!(!asset.derived_tags.contains(&untranscoded));
    assert!(ogg_of(root.path(), world, good).exists());
    assert!(webm_of(root.path(), world, good).exists());

    let kept = repo.get_asset(bad).await.unwrap().unwrap();
    assert!(kept.derived_tags.contains(&untranscoded));
    assert_eq!(
        std::fs::read(root.path().join(&kept.storage_key)).unwrap(),
        b"not audio"
    );
    assert!(!ogg_of(root.path(), world, bad).exists());

    let second = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!((second.converted, second.failed), (0, 1));
}

/// A browser names every `.webm` file a video. A stored one that holds only audio is converted and
/// takes its real type; one that holds video is left alone.
#[tokio::test]
async fn a_pass_converts_audio_stored_under_a_video_type() {
    let clip: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../client/shell/e2e-fixtures/media/note-clip.webm"
    ));
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let wav = crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 0.5);
    let wav_id = seed_unconverted(&repo, world, root.path(), &wav).await;
    let barrier = RwLock::new(());
    upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    let sound = std::fs::read(webm_of(root.path(), world, wav_id)).unwrap();

    let audio = seed_unconverted_as(&repo, world, root.path(), &sound, "video/webm").await;
    let video = seed_unconverted_as(&repo, world, root.path(), clip, "video/webm").await;
    let pass = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!((pass.converted, pass.failed), (1, 0));

    let asset = repo.get_asset(audio).await.unwrap().unwrap();
    assert_eq!(asset.content_type, "audio/webm");
    // The WebM reader does not report the last frame's padding.
    let length = asset.meta.duration_ms.unwrap();
    assert!((500..=520).contains(&length), "{length}");
    assert!(ogg_of(root.path(), world, audio).exists());
    let asset = repo.get_asset(video).await.unwrap().unwrap();
    assert_eq!(asset.content_type, "video/webm");
    assert!(!ogg_of(root.path(), world, video).exists());
}

/// Bytes replaced while the conversion runs win: the conversion is dropped and no file moves.
#[tokio::test]
async fn a_conversion_is_dropped_when_the_asset_was_replaced_meanwhile() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let wav = crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 0.5);
    let id = seed_unconverted(&repo, world, root.path(), &wav).await;
    let canonical = root.path().join(world.to_string()).join(id.to_string());
    let done = convert_one(
        &repo,
        id,
        6,
        canonical,
        "audio/wav".into(),
        &RwLock::new(()),
        &test_trash(),
    )
    .await;
    assert_eq!(done, Ok(Converted::Changed));
    assert!(!ogg_of(root.path(), world, id).exists());
    let files = std::fs::read_dir(root.path().join(world.to_string()))
        .unwrap()
        .count();
    assert_eq!(files, 1, "no staged file is left");
}

/// A swap that fails is counted as skipped, leaves the asset's files untouched and is retried and
/// completed by the next pass.
#[tokio::test]
async fn a_failed_swap_is_skipped_and_completed_by_the_next_pass() {
    fn refuse(_: &Path, _: &Path) -> std::io::Result<()> {
        Err(std::io::Error::other("injected"))
    }
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let id = seed(&repo, world, root.path(), 649, true, (true, true, true)).await;
    let old_webm = std::fs::read(webm_of(root.path(), world, id)).unwrap();
    let old_ogg = std::fs::read(ogg_of(root.path(), world, id)).unwrap();
    let barrier = RwLock::new(());

    let first = upgrade_with(&repo, root.path(), &barrier, refuse, &test_trash(), None).await;
    assert_eq!(first.skipped, 1);
    assert_eq!(first.written(), 0);
    assert_eq!(
        std::fs::read(webm_of(root.path(), world, id)).unwrap(),
        old_webm
    );
    assert_eq!(
        std::fs::read(ogg_of(root.path(), world, id)).unwrap(),
        old_ogg
    );

    let second = upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;
    assert_eq!(second.retranscoded, 1);
    assert_ne!(
        std::fs::read(ogg_of(root.path(), world, id)).unwrap(),
        old_ogg
    );
}

/// The swap takes the write side of the write barrier: while the write side is held (a backup or a
/// restore), the sweep stages its files and then waits, and it completes once the barrier frees.
#[tokio::test]
async fn timed_the_swap_waits_for_the_write_barrier() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let id = seed(&repo, world, root.path(), 648, true, (true, true, true)).await;
    let old_webm = std::fs::read(webm_of(root.path(), world, id)).unwrap();
    let barrier = RwLock::new(());
    let held = barrier.write().await;

    let trash = test_trash();
    let pass = upgrade_audio_derivatives(&repo, root.path(), &barrier, &trash);
    tokio::pin!(pass);
    assert!(
        tokio::time::timeout(Duration::from_millis(500), &mut pass)
            .await
            .is_err(),
        "the pass is waiting on the barrier"
    );
    assert_eq!(
        std::fs::read(webm_of(root.path(), world, id)).unwrap(),
        old_webm
    );
    drop(held);
    let report = pass.await;
    assert_eq!(report.remuxed, 1);
    assert_ne!(
        std::fs::read(webm_of(root.path(), world, id)).unwrap(),
        old_webm
    );
}

/// An asset replace, delete or reconvert holds the read side across its commit and file move. The
/// swap waits for every such holder to finish before it checks a fingerprint, so none can land
/// between the check and the rename.
#[tokio::test]
async fn timed_the_swap_waits_for_an_asset_write_holding_the_read_side() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let id = seed(&repo, world, root.path(), 648, true, (true, true, true)).await;
    let old_webm = std::fs::read(webm_of(root.path(), world, id)).unwrap();
    let barrier = RwLock::new(());
    let replace_in_flight = barrier.read().await;

    let trash = test_trash();
    let pass = upgrade_audio_derivatives(&repo, root.path(), &barrier, &trash);
    tokio::pin!(pass);
    assert!(
        tokio::time::timeout(Duration::from_millis(500), &mut pass)
            .await
            .is_err(),
        "the swap is waiting for the asset write to finish"
    );
    assert_eq!(
        std::fs::read(webm_of(root.path(), world, id)).unwrap(),
        old_webm
    );
    drop(replace_in_flight);
    assert_eq!(pass.await.remuxed, 1);
}

/// A trash that removes outright: these tests never inspect trashed files.
fn test_trash() -> crate::trash::Trash {
    crate::trash::Trash::new(
        std::env::temp_dir().join("shadowcat-test-trash"),
        crate::trash::TrashRetention::Disabled,
    )
}

/// The pass stores a loudness correction for transcoded audio that has none, and a second pass has
/// nothing left to measure. A file shorter than one gating block is stored as 0 dB so it is not
/// measured again.
#[tokio::test]
async fn a_pass_measures_audio_that_has_no_loudness_correction() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let long = seed(&repo, world, root.path(), 648, true, (false, false, false)).await;
    let short = seed(&repo, world, root.path(), 648, true, (false, false, false)).await;
    let dir = root.path().join(world.to_string());
    std::fs::write(
        dir.join(long.to_string()),
        crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 3.0),
    )
    .unwrap();
    std::fs::write(
        dir.join(short.to_string()),
        crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 0.2),
    )
    .unwrap();
    assert_eq!(repo.list_unmeasured_audio_assets().await.unwrap().len(), 2);
    let barrier = RwLock::new(());

    upgrade_audio_derivatives(&repo, root.path(), &barrier, &test_trash()).await;

    let long_gain = repo
        .get_asset(long)
        .await
        .unwrap()
        .unwrap()
        .meta
        .loudness_gain_db;
    let short_gain = repo
        .get_asset(short)
        .await
        .unwrap()
        .unwrap()
        .meta
        .loudness_gain_db;
    assert!(
        long_gain.is_some_and(|g| g.is_finite() && g != 0.0),
        "{long_gain:?}"
    );
    assert_eq!(short_gain, Some(0.0));
    assert!(repo
        .list_unmeasured_audio_assets()
        .await
        .unwrap()
        .is_empty());
}

/// The pass tells the caller of each correction it stores, with the asset's world and version, so
/// clients that cached the asset's metadata before the measurement can read the new correction.
#[tokio::test]
async fn a_pass_announces_each_loudness_correction_it_stores() {
    let (repo, world) = repo_with_world().await;
    let root = tempfile::tempdir().unwrap();
    let id = seed(&repo, world, root.path(), 648, true, (false, false, false)).await;
    std::fs::write(
        root.path().join(world.to_string()).join(id.to_string()),
        crate::data::asset::process::audio::tests::synth_wav_440hz_at(48_000, 3.0),
    )
    .unwrap();
    let barrier = RwLock::new(());
    let heard = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let notice: LoudnessNotice = {
        let heard = heard.clone();
        Arc::new(move |world, id, version| heard.lock().unwrap().push((world, id, version)))
    };

    upgrade_with(
        &repo,
        root.path(),
        &barrier,
        upgrade::rename_file,
        &test_trash(),
        Some(&notice),
    )
    .await;

    assert_eq!(*heard.lock().unwrap(), vec![(world, id, 7)]);
}
