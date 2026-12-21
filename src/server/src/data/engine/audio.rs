//! This module defines the `playlist` and `audio-state` engine bands.
//!
//! `playlist` is a standard-write-rules document (owner + `WRITE_FIELDS`, same as `table`/`note`).
//! `audio-state` is the world's singleton transport state: `WriteOrigin::ConfigSeed` alone creates
//! and deletes it, and `WriteOrigin::AudioTransport` alone updates it. The guards live in
//! `data::sqlite::authorize_create_intent`, `data::sqlite::authorize_update_access` and the delete
//! arm of `SqliteRepository::apply_intent`, beside the `system-defaults`/`ConfigSeed` guards. They
//! are not a `normalize_engine_opt`/`normalize_engine` rule, because those validators receive only the
//! doc_type and the engine value, never the write origin.

// Ratchet: every item in this module must carry a doc comment, enforced by
// the two crate-level deny attributes this module declares.
#![deny(missing_docs)]
#![deny(clippy::missing_docs_in_private_items)]

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

/// Doc_type for a playlist: a standalone world document, standard write rules.
pub const PLAYLIST_DOC_TYPE: &str = "playlist";
/// Doc_type for the world's singleton transport-state document. `WriteOrigin::ConfigSeed` alone
/// creates and deletes it and `WriteOrigin::AudioTransport` alone updates it; the module doc names
/// the guards.
pub const AUDIO_STATE_DOC_TYPE: &str = "audio-state";
/// `PlaylistEngine::validate`'s track-count cap.
pub const MAX_PLAYLIST_TRACKS: usize = 512;
/// The longest fade in or fade out a playlist or a track may have (10 seconds).
pub const MAX_PLAYLIST_FADE_MS: u32 = 10_000;
/// The fade in and the fade out of a music or ambience playlist whose GM set none. Equals the
/// client's constant of the same name, which the playlist sheet shows.
pub const DEFAULT_PLAYLIST_FADE_MS: u32 = 2_000;
/// `AudioStateEngine::validate`'s concurrently-playing-entries cap.
pub const MAX_PLAYING_TRACKS: usize = 16;
/// How many ended sounds `AudioStateEngine.finished` remembers; past it the oldest is forgotten.
pub const MAX_FINISHED_TRACKS: usize = 64;

/// How a playlist plays its tracks. A track's own `loop` flag repeats that one track in every mode.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::PlaylistMode;
///
/// assert_ne!(PlaylistMode::Sequential, PlaylistMode::Shuffle);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "snake_case")]
pub enum PlaylistMode {
    /// Each track is a one-shot trigger: `AudioOp::Play` naming a `track_index` starts that
    /// track, and a `Play` naming none (the "play all" button, a scene background) starts every
    /// track at once, each as its own `PlayingTrack` with its own loop flag. An ended or skipped
    /// entry is removed rather than advanced.
    Soundboard,
    /// Tracks play in authored array order and start over from the first after the last.
    Sequential,
    /// Tracks play in an order derived from `AudioStateEngine.shuffle_seed`, deterministic so
    /// every client's "up next" display agrees, and start over after the last.
    Shuffle,
}

/// A device-independent audio bus a playlist or a one-shot sound plays through. `"master"` and
/// `"ui"` are client-only mixer buses (device volume/mute only) and are never a server-side
/// channel value — a track or emitter always names one of these three.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::AudioChannel;
///
/// assert_ne!(AudioChannel::Music, AudioChannel::Ambience);
/// ```
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(rename_all = "lowercase")]
pub enum AudioChannel {
    /// Background music.
    Music,
    /// Environmental ambience loops.
    Ambience,
    /// Sound effects, one-shots, and spatial emitters.
    Sfx,
}

/// One track in a playlist.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::PlaylistTrack;
///
/// let track = PlaylistTrack { asset: "11111111-1111-1111-1111-111111111111".into(), name: None, gain: 0.8, loop_: true, synced: false, fade_in_ms: None, fade_out_ms: None };
/// assert!(track.loop_);
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlaylistTrack {
    /// Asset id of the audio to play.
    pub asset: String,
    /// Display name shown in the "now playing"/track list; `None` falls back to the asset's own
    /// filename client-side.
    #[serde(default)]
    pub name: Option<String>,
    /// The track's volume for everyone who sets none of their own, `0..=1` (presentation range; ingress validates finiteness).
    pub gain: f64,
    /// Repeat this track until it is skipped or stopped, in every mode. A looping track never
    /// moves on by itself; the playlist's `mode` governs the move after a track that ends.
    #[serde(rename = "loop")]
    pub loop_: bool,
    /// Keep every listener at the same point of this track. A synced track starts at once for
    /// everyone and plays a late or entering listener from the shared position; an unsynced track
    /// plays from its beginning for each listener, however late it loads. Absent = `false`.
    #[serde(default)]
    pub synced: bool,
    /// How long this track takes to reach its volume when it starts, ms; `0` starts at once. `None` =
    /// the playlist's `fade_in_ms`, also when that changes.
    /// At most `MAX_PLAYLIST_FADE_MS`.
    #[serde(default, rename = "fadeInMs")]
    #[ts(optional = nullable)]
    #[schemars(range(max = MAX_PLAYLIST_FADE_MS))]
    pub fade_in_ms: Option<u32>,
    /// How long this track takes to fall silent when it ends, stops or is replaced, ms; `0` cuts.
    /// `None` = the playlist's `fade_out_ms`, also when that changes.
    /// At most `MAX_PLAYLIST_FADE_MS`.
    #[serde(default, rename = "fadeOutMs")]
    #[ts(optional = nullable)]
    #[schemars(range(max = MAX_PLAYLIST_FADE_MS))]
    pub fade_out_ms: Option<u32>,
}

/// The engine body of a "playlist" document. Envelope `name` is the playlist's display name.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::{AudioChannel, PlaylistEngine, PlaylistMode, PlaylistTrack};
///
/// let playlist = PlaylistEngine {
///     tracks: vec![PlaylistTrack { asset: "11111111-1111-1111-1111-111111111111".into(), name: None, gain: 1.0, loop_: false, synced: false, fade_in_ms: None, fade_out_ms: None }],
///     mode: PlaylistMode::Sequential,
///     channel: AudioChannel::Music,
///     fade_in_ms: Some(500),
///     fade_out_ms: None,
///     start_gain: None,
/// };
/// assert!(playlist.validate().is_ok());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlaylistEngine {
    /// The tracks, in authored order. Whole-array replaced on edit (`set_pointer` cannot grow
    /// arrays), same as every other engine array (`TableEngine.rows`, `NoteEngine`'s siblings).
    /// At most `MAX_PLAYLIST_TRACKS`.
    #[schemars(length(max = MAX_PLAYLIST_TRACKS))]
    pub tracks: Vec<PlaylistTrack>,
    /// How the playlist advances between tracks.
    pub mode: PlaylistMode,
    /// The mixer channel every track in this playlist plays through.
    pub channel: AudioChannel,
    /// The fade in of every track that sets none of its own, ms. `None` = the channel's default
    /// (`DEFAULT_PLAYLIST_FADE_MS` on music and ambience, `0` on effects).
    /// At most `MAX_PLAYLIST_FADE_MS`.
    #[serde(default, rename = "fadeInMs")]
    #[ts(optional = nullable)]
    #[schemars(range(max = MAX_PLAYLIST_FADE_MS))]
    pub fade_in_ms: Option<u32>,
    /// The fade out of every track that sets none of its own, ms. `None` = the channel's default, as
    /// for `fade_in_ms`.
    /// At most `MAX_PLAYLIST_FADE_MS`.
    #[serde(default, rename = "fadeOutMs")]
    #[ts(optional = nullable)]
    #[schemars(range(max = MAX_PLAYLIST_FADE_MS))]
    pub fade_out_ms: Option<u32>,
    /// The starting volume, `0..=1`: the gain a track gets when it is added. Changing it leaves the
    /// tracks already there as they are. `None` = the world's starting volume for the channel
    /// (`AudioOverlay`'s `*_start_gain`).
    #[serde(default, rename = "startGain")]
    #[ts(optional = nullable)]
    pub start_gain: Option<f64>,
}

impl PlaylistEngine {
    /// The fade in and the fade out `track` plays with, ms: its own where it sets one, else the
    /// playlist's, else the channel's default.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::audio::{AudioChannel, PlaylistEngine, PlaylistMode, PlaylistTrack};
    ///
    /// let track = PlaylistTrack { asset: "a".into(), name: None, gain: 1.0, loop_: false, synced: false, fade_in_ms: Some(0), fade_out_ms: None };
    /// let playlist = PlaylistEngine { tracks: vec![], mode: PlaylistMode::Sequential, channel: AudioChannel::Music, fade_in_ms: Some(500), fade_out_ms: None, start_gain: None };
    /// assert_eq!(playlist.fades(&track), (0, 2_000));
    /// ```
    pub fn fades(&self, track: &PlaylistTrack) -> (u32, u32) {
        let default = match self.channel {
            AudioChannel::Music | AudioChannel::Ambience => DEFAULT_PLAYLIST_FADE_MS,
            AudioChannel::Sfx => 0,
        };
        let resolve = |own: Option<u32>, playlist: Option<u32>| own.or(playlist).unwrap_or(default);
        (
            resolve(track.fade_in_ms, self.fade_in_ms),
            resolve(track.fade_out_ms, self.fade_out_ms),
        )
    }

    /// Ingress validation beyond serde shape: track count and per-field caps (`MAX_PLAYLIST_TRACKS`,
    /// valid asset ids, finite gains, `MAX_PLAYLIST_FADE_MS`, a starting volume within 0 to 1).
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::audio::{AudioChannel, PlaylistEngine, PlaylistMode};
    ///
    /// let empty = PlaylistEngine { tracks: vec![], mode: PlaylistMode::Sequential, channel: AudioChannel::Music, fade_in_ms: None, fade_out_ms: None, start_gain: None };
    /// assert!(empty.validate().is_ok()); // an empty playlist is legal (nothing to play yet)
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        if self.tracks.len() > MAX_PLAYLIST_TRACKS {
            return Err(format!(
                "a playlist may have at most {MAX_PLAYLIST_TRACKS} tracks, got {}",
                self.tracks.len()
            ));
        }
        for track in &self.tracks {
            crate::data::engine::geometry::validate_asset_ref(&track.asset)
                .map_err(|m| format!("track asset: {m}"))?;
            if !track.gain.is_finite() {
                return Err("every track's gain must be finite".into());
            }
        }
        let of_tracks = self
            .tracks
            .iter()
            .flat_map(|t| [t.fade_in_ms, t.fade_out_ms]);
        let fades = of_tracks.chain([self.fade_in_ms, self.fade_out_ms]);
        if fades.flatten().any(|ms| ms > MAX_PLAYLIST_FADE_MS) {
            return Err(format!("a fade may take at most {MAX_PLAYLIST_FADE_MS} ms"));
        }
        if self.start_gain.is_some_and(|g| !(0.0..=1.0).contains(&g)) {
            return Err("startGain must be within 0 to 1".into());
        }
        Ok(())
    }
}

/// One currently-playing (or paused) entry on the world's `audio-state` singleton.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::{AudioChannel, PlayingTrack};
/// use uuid::Uuid;
///
/// let entry = PlayingTrack {
///     id: Uuid::new_v4(),
///     playlist: None,
///     track_index: 0,
///     asset: "22222222-2222-2222-2222-222222222222".into(),
///     channel: AudioChannel::Sfx,
///     gain: 1.0,
///     loop_: false,
///     synced: false,
///     fade_in_ms: 0,
///     fade_out_ms: 0,
///     started_at: 0.0,
///     paused_at: None,
///     session_paused: false,
///     background_gain: None,
/// };
/// assert!(entry.paused_at.is_none());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct PlayingTrack {
    /// Stable id for this playing entry — `AudioOp` targets it, and a `Next`/`Prev` advance
    /// assigns a FRESH id so a stale client report (naming the pre-advance id) is a no-op.
    pub id: Uuid,
    /// The source playlist, or `None` for a direct `AudioOp::Play` naming an asset with no
    /// playlist.
    #[serde(default)]
    pub playlist: Option<Uuid>,
    /// Index into the source playlist's `tracks` (meaningless when `playlist` is `None`).
    #[serde(rename = "trackIndex")]
    pub track_index: u32,
    /// Asset id currently playing (resolved from the playlist track, or given directly).
    pub asset: String,
    /// The mixer channel this entry plays through.
    pub channel: AudioChannel,
    /// Effective gain for this entry, `0..=1` (presentation range; ingress validates
    /// finiteness) — resolved from the source track's gain, or `AudioOp::Play`'s own `gain`.
    pub gain: f64,
    /// Loop this entry when it reaches its end.
    #[serde(rename = "loop")]
    pub loop_: bool,
    /// The source track's `synced` flag, kept equal to it while the entry plays: a synced entry
    /// keeps every listener at the shared position, an unsynced one plays from its beginning for
    /// each listener. A direct play and a one-shot sound carry `false`.
    #[serde(default)]
    pub synced: bool,
    /// The fade in the entry starts with, ms (`PlaylistEngine::fades`), kept equal to its track's
    /// while it plays; `0` for a sound of no playlist.
    #[serde(default, rename = "fadeInMs")]
    pub fade_in_ms: u32,
    /// The fade out the entry ends with, ms, as `fade_in_ms`.
    #[serde(default, rename = "fadeOutMs")]
    pub fade_out_ms: u32,
    /// Server wall-clock ms at which this entry's position 0 was live. `f64`, not `i64`:
    /// `ws::protocol::ServerMsg::MoveStream.start_server_ms` is the existing precedent for a
    /// server-clock-ms field on a ts-rs-derived type a client reads directly — `i64`/`u64`
    /// generate as TS `bigint` (JSON has none, so `JSON.parse` always yields `number`, a
    /// silent type/runtime mismatch; see `table::RowRange`'s own doc for why THAT struct
    /// avoids `i64`).
    #[serde(rename = "startedAt")]
    pub started_at: f64,
    /// Server wall-clock ms at which this entry was paused; `Some` ⇒ paused. Same `f64`
    /// rationale as `started_at`.
    #[serde(default, rename = "pausedAt")]
    pub paused_at: Option<f64>,
    /// `true` when the session pause (`SessionState.paused` with `pause_audio`) paused this entry;
    /// the session resume resumes only entries carrying it, so a track the GM paused by hand stays
    /// paused. Cleared by every `AudioOp::Resume` and by the session resume.
    #[serde(default, rename = "sessionPaused")]
    pub session_paused: bool,
    /// `Some(volume)` when this entry plays for the active scene's background audio list
    /// (`SceneEngine.background_audio`): the list item's volume, which multiplies the gain of
    /// every track the item plays, so an advance to the playlist's next track keeps it. Such an
    /// entry stays on its channel through an advance and is the only kind the scene's list starts
    /// and stops; an entry started by hand carries `None`.
    #[serde(default, rename = "backgroundGain")]
    #[ts(optional = nullable)]
    pub background_gain: Option<f64>,
}

impl PlayingTrack {
    /// How long before its end a track of `duration_ms` begins to fade out, ms: its fade out, but at
    /// most half the track. The next track of a playlist starts at that moment, so the half keeps a
    /// track that is shorter than its fade from being followed as soon as it begins.
    /// `TrackPlayer` in the client computes the same time for each listener.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::audio::PlayingTrack;
    ///
    /// let entry: PlayingTrack = serde_json::from_value(serde_json::json!({
    ///     "id": uuid::Uuid::nil(), "trackIndex": 0, "asset": "a", "channel": "music", "gain": 1.0,
    ///     "loop": false, "startedAt": 0.0, "fadeInMs": 1000, "fadeOutMs": 3000,
    /// })).unwrap();
    /// assert_eq!(entry.end_fade_ms(60_000.0), 3_000.0);
    /// assert_eq!(entry.end_fade_ms(2_000.0), 1_000.0);
    /// ```
    pub fn end_fade_ms(&self, duration_ms: f64) -> f64 {
        f64::from(self.fade_out_ms).min(duration_ms / 2.0)
    }
}

/// A sound that reached its end by the server's clock and that a listener who began it late may still
/// be hearing. Only an end of its own is recorded: a sound the GM stopped, skipped or moved is in
/// neither list, so a listener tells the two apart without guessing from a clock.
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::{AudioChannel, FinishedTrack, PlayingTrack};
/// use uuid::Uuid;
///
/// let finished = FinishedTrack {
///     track: PlayingTrack {
///         id: Uuid::new_v4(),
///         playlist: None,
///         track_index: 0,
///         asset: "22222222-2222-2222-2222-222222222222".into(),
///         channel: AudioChannel::Sfx,
///         gain: 1.0,
///         loop_: false,
///         synced: false,
///         fade_in_ms: 0,
///         fade_out_ms: 0,
///         started_at: 0.0,
///         paused_at: None,
///         session_paused: false,
///         background_gain: None,
///     },
///     next: None,
/// };
/// assert!(finished.next.is_none());
/// ```
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct FinishedTrack {
    /// The entry as it played, with Loop and Synced off: it is heard to its end once, from where
    /// each listener is. A pause that covers it sets its `paused_at` as it does a playing entry's.
    pub track: PlayingTrack,
    /// The id of the entry that took its place when the playlist moved on, which a listener hears
    /// after it; `None` for a soundboard sound and a lone sound.
    #[serde(default)]
    pub next: Option<Uuid>,
}

/// The engine body of the world's singleton "audio-state" document: the server's own transport
/// writes only. Every recipient's copy is authoritative (broadcast, standard) — a joiner or
/// reconnect hears exactly what the table hears with no replay protocol, since position is
/// always derivable from `started_at`/`pausedAt` plus the calibrated server clock
/// (`WsClient.serverNow()`).
///
/// # Examples
///
/// ```
/// use shadowcat::data::engine::audio::AudioStateEngine;
///
/// let state = AudioStateEngine::default();
/// assert!(state.playing.is_empty());
/// ```
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS, schemars::JsonSchema)]
#[ts(export, export_to = "../../types/generated/engine/")]
#[serde(deny_unknown_fields, rename_all = "camelCase", default)]
pub struct AudioStateEngine {
    /// Currently playing/paused entries, at most `MAX_PLAYING_TRACKS`.
    #[schemars(length(max = MAX_PLAYING_TRACKS))]
    pub playing: Vec<PlayingTrack>,
    /// Sounds that ended by themselves, oldest first, at most `MAX_FINISHED_TRACKS`. A Stop all, and
    /// a Stop, a skip, a Seek or a newly set Synced on the entry that follows one, removes it.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(as = "Option<Vec<FinishedTrack>>", optional)]
    #[schemars(length(max = MAX_FINISHED_TRACKS))]
    pub finished: Vec<FinishedTrack>,
    /// Deterministic shuffle order seed — every client reproduces the same "up next" order for
    /// `PlaylistMode::Shuffle` from this seed, never a client-local `Math.random()`. `u32`, not
    /// `u64`: same bigint-drift rationale as `PlayingTrack.started_at` — a 4-billion-state seed
    /// space is ample for a display-only shuffle order.
    #[serde(rename = "shuffleSeed")]
    pub shuffle_seed: u32,
}

impl AudioStateEngine {
    /// Ingress validation beyond serde shape: at most `MAX_PLAYING_TRACKS` concurrently
    /// playing entries and `MAX_FINISHED_TRACKS` finished ones, each carrying a valid asset ref.
    ///
    /// # Examples
    ///
    /// ```
    /// use shadowcat::data::engine::audio::AudioStateEngine;
    ///
    /// assert!(AudioStateEngine::default().validate().is_ok());
    /// ```
    pub fn validate(&self) -> Result<(), String> {
        if self.playing.len() > MAX_PLAYING_TRACKS {
            return Err(format!(
                "at most {MAX_PLAYING_TRACKS} tracks may play at once, got {}",
                self.playing.len()
            ));
        }
        if self.finished.len() > MAX_FINISHED_TRACKS {
            return Err(format!(
                "at most {MAX_FINISHED_TRACKS} finished tracks are kept, got {}",
                self.finished.len()
            ));
        }
        let finished = self.finished.iter().map(|f| &f.track);
        for entry in self.playing.iter().chain(finished) {
            crate::data::engine::geometry::validate_asset_ref(&entry.asset)
                .map_err(|m| format!("playing entry asset: {m}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
