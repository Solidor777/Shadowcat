//! This module is the background sweep that upgrades stale Opus derivatives and converts stored
//! audio that has none.
//!
//! `process::audio::upgrade` defines when a derivative is stale and how each stale sibling is
//! repaired.
//!
//! The sweep runs once per server start, after the listener is bound, and once after a world
//! import, whose bundle may hold unconverted audio. It takes one asset at a time. The
//! decode and mux work of an asset runs on the blocking pool without any lock, and only the swap
//! (a rename of a staged file over each sibling) holds the write side of the write barrier, which
//! excludes every asset replace, delete and reconvert (they hold the read side) for the length of
//! the fingerprint checks and renames. A conversion also records the length and sample rate on
//! the asset's row, after the files are in place, so one that stops half way runs again. An asset
//! that cannot be converted keeps its files and is logged.
//!
//! The sweep bumps no asset version: the derivative's `ETag` is derived from the served file's length,
//! modification time and head bytes, so a rewritten sibling is a new validator for every cache
//! without a version change. The one thing it announces is a stored loudness correction, through the
//! `LoudnessNotice` its caller passes, so connected clients drop the metadata they cached before the
//! measurement.

#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use std::path::{Path, PathBuf};
use std::sync::Arc;

use tokio::sync::RwLock;
use uuid::Uuid;

use super::process::audio::upgrade::{self, Applied, Kind, Plan, Rename};
use crate::data::sqlite::SqliteRepository;
use crate::trash::Trash;

/// Called with `(world id, asset id, asset version)` each time the sweep stores an asset's loudness
/// correction, so the server can tell the world's connected clients.
pub type LoudnessNotice = Arc<dyn Fn(Uuid, Uuid, i64) + Send + Sync>;

/// What one pass of the sweep did.
///
/// # Examples
///
/// ```
/// use shadowcat::data::asset::audio_upgrade::UpgradeReport;
///
/// let report = UpgradeReport::default();
/// assert_eq!(report.examined, 0);
/// assert_eq!(report.written(), 0);
/// ```
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct UpgradeReport {
    /// Audio assets examined.
    pub examined: usize,
    /// Assets whose siblings were already current.
    pub current: usize,
    /// Assets whose WebM sibling (`WEBM_SUFFIX`) was remuxed from its Ogg sibling's (`OPUS_SUFFIX`)
    /// packets.
    pub remuxed: usize,
    /// Assets re-encoded from the stored original (tail-loss assets and WebM-only assets).
    pub retranscoded: usize,
    /// Tail-loss assets with no stored original: the WebM was remuxed to its decodable length and
    /// the lost tail cannot be recovered.
    pub unrepairable_tail: usize,
    /// Assets that had no Opus siblings and were converted.
    pub converted: usize,
    /// Assets selected again by the next pass: those where no write could improve the files, those
    /// whose files changed under the sweep and those whose swap failed.
    pub skipped: usize,
    /// Assets whose planning or staging failed (an unreadable sibling, a failed decode) or whose
    /// planning or swap task did not complete.
    pub failed: usize,
}

impl UpgradeReport {
    /// Assets whose files the pass wrote: the remuxed, re-encoded, tail-repaired and converted
    /// ones.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::asset::audio_upgrade::UpgradeReport;
    ///
    /// let report = UpgradeReport {
    ///     remuxed: 1,
    ///     retranscoded: 2,
    ///     unrepairable_tail: 3,
    ///     converted: 4,
    ///     skipped: 5,
    ///     ..UpgradeReport::default()
    /// };
    /// assert_eq!(report.written(), 10);
    /// ```
    pub fn written(&self) -> usize {
        self.remuxed + self.retranscoded + self.unrepairable_tail + self.converted
    }
}

/// Upgrades every transcoded audio asset's stale Opus siblings and converts every unconverted
/// one, one asset at a time, and reports what it did. `assets_dir` is the asset store root and `barrier` the write barrier whose write
/// side the swap holds.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::data::asset::audio_upgrade::upgrade_audio_derivatives;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::trash::{Trash, TrashRetention};
///
/// let repo = SqliteRepository::connect("sqlite::memory:").await.unwrap();
/// let dir = tempfile::tempdir().unwrap();
/// let trash = Trash::new(dir.path().join("trash"), TrashRetention::default());
/// let barrier = tokio::sync::RwLock::new(());
/// let report = upgrade_audio_derivatives(&repo, dir.path(), &barrier, &trash).await;
/// assert_eq!(report.examined, 0);
/// # }
/// ```
pub async fn upgrade_audio_derivatives(
    repo: &SqliteRepository,
    assets_dir: &Path,
    barrier: &RwLock<()>,
    trash: &Trash,
) -> UpgradeReport {
    upgrade_with(repo, assets_dir, barrier, upgrade::rename_file, trash, None).await
}

/// `upgrade_audio_derivatives` with the rename each swap performs, so a test can fail one.
pub(crate) async fn upgrade_with(
    repo: &SqliteRepository,
    assets_dir: &Path,
    barrier: &RwLock<()>,
    rename: Rename,
    trash: &Trash,
    notice: Option<&LoudnessNotice>,
) -> UpgradeReport {
    let mut report = UpgradeReport::default();
    let assets = match repo.list_transcoded_audio_assets().await {
        Ok(a) => a,
        Err(e) => {
            tracing::warn!(error = %e, "audio derivative upgrade: listing assets failed");
            return report;
        }
    };
    for (id, storage_key) in assets {
        report.examined += 1;
        upgrade_one(
            id,
            assets_dir.join(storage_key),
            barrier,
            rename,
            trash,
            &mut report,
        )
        .await;
    }
    match repo.list_unconverted_audio_assets().await {
        Ok(assets) => {
            for (id, storage_key, content_type, version) in assets {
                report.examined += 1;
                let canonical = assets_dir.join(storage_key);
                match convert_one(repo, id, version, canonical, content_type, barrier, trash).await
                {
                    Ok(Converted::Yes) => {
                        report.converted += 1;
                        tracing::info!(%id, "audio conversion: stored audio converted");
                    }
                    Ok(Converted::NotAudio) => report.current += 1,
                    Ok(Converted::Changed) => report.skipped += 1,
                    Err(error) => {
                        report.failed += 1;
                        tracing::warn!(%id, %error, "audio conversion: the stored audio cannot be converted and is kept as it is");
                    }
                }
            }
        }
        Err(e) => tracing::warn!(error = %e, "audio conversion: listing assets failed"),
    }
    measure_loudness(repo, assets_dir, barrier, notice).await;
    report
}

/// Measures the loudness correction of every audio asset that has none and stores it. Runs last, so
/// audio converted earlier in the pass is measured too. Audio that cannot be decoded keeps no
/// correction and is tried again by the next pass.
///
/// The version read under the write barrier names the bytes that are measured: no replace is half
/// done while the barrier's write side is held. The correction is stored only while the asset is
/// still at that version, so a replace that landed during the measurement keeps its own (not yet
/// measured) state, and `notice` is called for each correction stored.
async fn measure_loudness(
    repo: &SqliteRepository,
    assets_dir: &Path,
    barrier: &RwLock<()>,
    notice: Option<&LoudnessNotice>,
) {
    let assets = match repo.list_unmeasured_audio_assets().await {
        Ok(a) => a,
        Err(e) => {
            tracing::warn!(error = %e, "audio loudness: listing assets failed");
            return;
        }
    };
    for (id, storage_key) in assets {
        let (world, version) = {
            let _file_ops = barrier.write().await;
            match repo.get_asset(id).await {
                Ok(Some(asset)) => (asset.world_id, asset.version),
                Ok(None) => continue,
                Err(error) => {
                    tracing::warn!(%id, %error, "audio loudness: reading the asset failed");
                    continue;
                }
            }
        };
        let canonical = assets_dir.join(storage_key);
        let measured = tokio::task::spawn_blocking(move || {
            super::process::audio::measure_loudness_gain_db(&canonical)
        })
        .await;
        match measured {
            Ok(Ok(gain_db)) => match repo.set_audio_loudness(id, version, gain_db).await {
                Ok(true) => {
                    if let Some(notice) = notice {
                        notice(world, id, version);
                    }
                }
                Ok(false) => {}
                Err(error) => {
                    tracing::warn!(%id, %error, "audio loudness: storing the correction failed");
                }
            },
            Ok(Err(error)) => {
                tracing::warn!(%id, %error, "audio loudness: the audio cannot be measured");
            }
            Err(error) => tracing::warn!(%id, %error, "audio loudness: measuring task failed"),
        }
    }
}

/// What `convert_one` did.
#[derive(Debug, PartialEq, Eq)]
enum Converted {
    /// The asset has its siblings now.
    Yes,
    /// The file is stored under another type than audio and is not audio alone.
    NotAudio,
    /// The asset's bytes were replaced or it was deleted meanwhile, so the conversion was dropped.
    Changed,
}

/// Converts one asset stored without Opus siblings.
async fn convert_one(
    repo: &SqliteRepository,
    id: Uuid,
    version: i64,
    canonical: PathBuf,
    content_type: String,
    barrier: &RwLock<()>,
    trash: &Trash,
) -> Result<Converted, String> {
    let convert_trash = trash.clone();
    let staged = tokio::task::spawn_blocking(move || {
        upgrade::convert(&canonical, &content_type, &convert_trash)
    })
    .await
    .map_err(|e| e.to_string())?;
    if matches!(staged, Ok(None)) {
        return Ok(Converted::NotAudio);
    }
    // Every asset replace, delete and reconvert holds the read side, so the version read here
    // still holds when the files move.
    let _file_ops = barrier.write().await;
    let current = match repo.get_asset(id).await {
        Ok(asset) => asset.is_some_and(|a| a.version == version),
        Err(e) => {
            if let Ok(Some(staged)) = &staged {
                staged.discard(trash);
            }
            return Err(e.to_string());
        }
    };
    // Checked before the conversion's own error, which a file deleted meanwhile causes.
    if !current {
        if let Ok(Some(staged)) = &staged {
            staged.discard(trash);
        }
        return Ok(Converted::Changed);
    }
    let Some(staged) = staged? else {
        return Ok(Converted::NotAudio);
    };
    staged.apply(trash).map_err(|e| e.to_string())?;
    repo.set_audio_converted(
        id,
        &staged.content_type,
        staged.duration_ms,
        staged.sample_rate,
    )
    .await
    .map_err(|e| e.to_string())?;
    Ok(Converted::Yes)
}

/// Plans, stages and swaps one asset, recording the outcome in `report`.
async fn upgrade_one(
    id: Uuid,
    canonical: PathBuf,
    barrier: &RwLock<()>,
    rename: Rename,
    trash: &Trash,
    report: &mut UpgradeReport,
) {
    let plan_trash = trash.clone();
    let planned = tokio::task::spawn_blocking(move || upgrade::plan(&canonical, &plan_trash)).await;
    let (kind, staged) = match planned {
        Ok(Ok(Plan::Current)) => {
            report.current += 1;
            return;
        }
        Ok(Ok(Plan::Unrepairable(reason))) => {
            tracing::debug!(%id, reason, "audio derivative upgrade: nothing to write");
            report.skipped += 1;
            return;
        }
        Ok(Ok(Plan::Write { kind, staged })) => (kind, staged),
        Ok(Err(error)) => {
            tracing::warn!(%id, %error, "audio derivative upgrade: staging failed");
            report.failed += 1;
            return;
        }
        Err(error) => {
            tracing::warn!(%id, %error, "audio derivative upgrade: planning task failed");
            report.failed += 1;
            return;
        }
    };
    // `apply` checks each target's fingerprint and then renames over it. A replace, delete or
    // reconvert landing between the two would be overwritten by bytes built from the old file, so
    // the swap takes the write side, which excludes every holder of the read side (all of them).
    let _file_ops = barrier.write().await;
    let apply_trash = trash.clone();
    let applied =
        tokio::task::spawn_blocking(move || upgrade::apply(&staged, rename, &apply_trash)).await;
    match applied {
        Ok(Applied::Done(files)) => match kind {
            Kind::Remux => {
                report.remuxed += 1;
                tracing::info!(%id, files, "audio derivative upgrade: webm remuxed");
            }
            Kind::Retranscode => {
                report.retranscoded += 1;
                tracing::info!(%id, files, "audio derivative upgrade: re-encoded from the stored original");
            }
            Kind::RemuxToDecodableLength => {
                report.unrepairable_tail += 1;
                tracing::warn!(
                    %id,
                    "audio derivative upgrade: the stored original is missing, so the samples an older encoder dropped from the end cannot be recovered; the webm was remuxed to its decodable length"
                );
            }
        },
        Ok(Applied::Skipped(reason)) => {
            tracing::warn!(%id, %reason, "audio derivative upgrade: swap skipped, retried on the next start");
            report.skipped += 1;
        }
        Err(error) => {
            tracing::warn!(%id, %error, "audio derivative upgrade: swap task failed");
            report.failed += 1;
        }
    }
}

/// Starts `upgrade_audio_derivatives` as a detached task, for the server to call once its
/// listener is bound. The task ends when the pass does. `notice` is called for each loudness
/// correction the pass stores.
///
/// # Examples
///
/// ```
/// # #[tokio::main] async fn main() {
/// use shadowcat::data::asset::audio_upgrade::spawn_audio_upgrade;
/// use shadowcat::data::sqlite::SqliteRepository;
/// use shadowcat::trash::{Trash, TrashRetention};
/// use std::sync::Arc;
///
/// let repo = Arc::new(SqliteRepository::connect("sqlite::memory:").await.unwrap());
/// let barrier = Arc::new(tokio::sync::RwLock::new(()));
/// let trash = Arc::new(Trash::new(std::env::temp_dir().join("trash"), TrashRetention::Disabled));
/// let notice: shadowcat::data::asset::audio_upgrade::LoudnessNotice = Arc::new(|_world, _asset, _version| {});
/// let report = spawn_audio_upgrade(repo, std::env::temp_dir(), barrier, trash, notice).await.unwrap();
/// assert_eq!(report.examined, 0);
/// # }
/// ```
pub fn spawn_audio_upgrade(
    repo: Arc<SqliteRepository>,
    assets_dir: PathBuf,
    barrier: Arc<RwLock<()>>,
    trash: Arc<Trash>,
    notice: LoudnessNotice,
) -> tokio::task::JoinHandle<UpgradeReport> {
    tokio::spawn(async move {
        upgrade_with(
            &repo,
            &assets_dir,
            &barrier,
            upgrade::rename_file,
            &trash,
            Some(&notice),
        )
        .await
    })
}

#[cfg(test)]
mod tests;
