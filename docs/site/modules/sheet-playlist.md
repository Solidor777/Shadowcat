# sheet-playlist

## Purpose

The sheet for the `playlist` doc_type, registered at priority 0. Edits the playlist's name,
playback mode (soundboard, sequential or shuffle), mixer channel, starting volume, fade in and fade out, and its ordered tracks (asset, per-track
name/volume/fade in/fade out/loop/synced) via a whole-array editor. The **Starting volume** is the volume a track gets when it is added; until it is
set, and again when the field is emptied, it is the world's for the playlist's channel. Changing it does not change
the tracks already there. A track's volume is the shared slider of the audio module page: the track's default for a
person who may edit the playlist, their own volume for anybody else. The fades are in seconds (0 to 10, one decimal). A playlist
shows 2 seconds for both on the music or ambience channel and 0 on effects until they are set. A track's own
fields are blank and show the playlist's time behind them; a track with a value of its own, 0 included, no longer follows the
playlist, and emptying the field makes it follow again. A track's **Synced** checkbox (off by default) keeps every listener at the
same point of that track instead of letting each hear it from the beginning; see the audio module page.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `sheet-playlist:sheet` | `shadowcat.sheet:playlist` | `PlaylistSheet` | sheet priority 0 |

## Components

- `PlaylistSheet.svelte` — name/mode/channel/starting volume/fade in/fade out fields; the tracks editor.
- `trackOps.ts` — pure, `structuredClone`-based helpers over `PlaylistEngine.tracks`; every
  mutation replaces the whole array via `setField` (`set_pointer` cannot grow arrays).

## Contracts & seams

- **Provides** `shadowcat.sheet:playlist` (multi; via `sheetContract(PLAYLIST_DOC_TYPE)`).
- The track asset picker calls `ctx.pickAsset({ kind: "audio" })`.
- Each track has two play buttons. **Me** plays it only on this device, via `ctx.audio.playOneShot`, on the
  playlist's channel, so at the volume the person would hear it at when it plays for everyone; a muted channel silences it, the
  person's own mute of that one sound does not. **Everyone**, shown to
  a GM in all three modes, plays it for everyone with a `play` op for that track: a sequential or shuffle playlist takes over at once
  with its fades and goes on from that track, a soundboard plays it beside its other sounds.

## Pointers

- Source: `src/modules/sheet-playlist/`
- API: [`@shadowcat/module-sheet-playlist`](/api/ts/modules/_shadowcat_module-sheet-playlist.html)
