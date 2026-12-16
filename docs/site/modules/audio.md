# audio

## Purpose

The Audio panel: channel gain/mute sliders (kept with the user's account), the GM-only "now playing" transport
(pause/resume/stop/next/prev/seek and two volume sliders, plus stop-all), every user's own volume and mute for each
playing sound, a recently played list with replay, and the playlists list with live search, per-row Play,
Create/Delete, and open-sheet.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `audio:panel` | `shadowcat.panel` | `AudioPanel` | order 4, launcher-closed, icon `audio` |
| `audio:settings` | `shadowcat.settings-section` | `AudioSettings` | the size of the recently played list, 0 to 10 |

## Contracts & seams

- **Requires** `shadowcat.panel` (`PANEL_CONTRACT`) and the settings section contract; depends on `core-ui`.
- Transport controls render only for `ctx.role === "gm"`; a player sees the now-playing list
  read-only. `ctx.audio.transport` is fire-and-forget — a refusal surfaces as a
  shell-wide toast via `onAudioError`, never a rejected promise.
- The GM's "Now" slider sends `set_gain` when released, like seek, and follows the stored
  `PlayingTrack.gain` when another GM changes it; it changes this playback only. The "Default" slider
  (shown only for a sound that came from a playlist track) writes the volume to that
  `PlaylistTrack.gain` and sends `set_gain` so the playing sound follows at once. A player has neither.
- Every user's own volume and mute for a sound (`ctx.audio.setSound`, keyed by asset id) are device-local,
  persist in the `shadowcat.audio` mirror and apply whenever the sound plays again. An own volume replaces
  the GM's volume for that user; reset returns to it. Mute silences the sound and keeps its volume.
- Channel volumes and mutes (master, music, ambience, effects, interface) are stored with the user's account in
  `ui_state.global.audioChannels` and apply on every device. A user who never set them starts at 50% on each
  channel. A volume already saved on the device is taken into the account once, then dropped from the mirror.
- Every sound plays at an even loudness. Import measures its integrated loudness (ITU-R BS.1770-4 / EBU R128)
  and stores a correction in `AssetMeta.loudness_gain_db` (target -16 LUFS, a boost stops 1 dB below full scale);
  the file is not changed. The audio upgrade pass measures sounds uploaded earlier. A sound that cannot be
  measured (silence, under 400 ms) plays with no correction. A mono file is measured as two equal channels, as it
  plays on both speakers. The volumes people set stay between 0 and 100%; the correction is applied on top of
  them, so a boosted sound plays above its slider's full position (tracks, placed sounds, short effects,
  previews and replays alike). Without Web Audio a browser element cannot play above full volume, so only cuts
  apply there. A sound starts once its correction is known, and plays uncorrected when it cannot be loaded; when the
  next track of a playlist waits for its correction, the playing one keeps playing until it can crossfade. A placed
  mono sound is raised by 3 dB, the loss of a centred mono input through the stereo panner (Web Audio API,
  StereoPannerNode), so it plays as loud as a stereo file of the same measured loudness. When the upgrade pass
  stores a correction, connected clients forget their cached correction for that sound (`asset_changed` with op
  `measured`) and read it from the next play; listings and the stage do not reload.
- The GM sets, per channel (music, ambience, effects), the volume a newly added playlist track starts at, in
  percent (default 100%), under Game settings, Audio. Changing it later does not change existing tracks.
  All volumes are shown in percent.
- The recently played list (`ctx.audio.recent`, newest first, no duplicates) holds playlist tracks and
  short effects that asked to be listed (`OneShotOptions.recent`, set by VFX and dice sounds); previews and
  token or place sounds are not listed. Replay plays the sound on this device only. At size 0 the list is
  hidden.
- Delete is gated by `ctx.canDelete(doc)`, Create by `ctx.canCreate(PLAYLIST_DOC_TYPE)` — never
  `doc.owner === ctx.selfId`.
- Search sends `ctx.searchDocuments(q, { limit: 20, docTypes: [PLAYLIST_DOC_TYPE] })` — the one
  server-side filter, no client-side re-filter.
- Channel sliders/mutes call `ctx.audio.setChannel` directly; the shell saves the change to the user's
  account (`ui_state.global.audioChannels`), so it follows the user to every device.
- The GM "listen as" picker calls `ctx.audio.listenAs(tokenId | null)` — a fire-and-forget
  spatial-audio preview seam, independent of any token this connection owns.

## Pointers

- Source: `src/modules/audio/`
- API: [`@shadowcat/module-audio`](/api/ts/modules/_shadowcat_module-audio.html)
