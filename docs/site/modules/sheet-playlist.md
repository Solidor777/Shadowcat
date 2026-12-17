# sheet-playlist

## Purpose

The sheet for the `playlist` doc_type, registered at priority 0. Edits the playlist's name,
playback mode (soundboard, sequential or shuffle), mixer channel, crossfade duration, and its ordered tracks (asset, per-track
name/gain/loop/synced) via a whole-array editor. A track's **Synced** checkbox (off by default) keeps every listener at the
same point of that track instead of letting each hear it from the beginning; see the audio module page.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `sheet-playlist:sheet` | `shadowcat.sheet:playlist` | `PlaylistSheet` | sheet priority 0 |

## Components

- `PlaylistSheet.svelte` — name/mode/channel/fade fields; the tracks editor.
- `trackOps.ts` — pure, `structuredClone`-based helpers over `PlaylistEngine.tracks`; every
  mutation replaces the whole array via `setField` (`set_pointer` cannot grow arrays).

## Contracts & seams

- **Provides** `shadowcat.sheet:playlist` (multi; via `sheetContract(PLAYLIST_DOC_TYPE)`).
- The track asset picker calls `ctx.pickAsset({ kind: "audio" })`; an inline preview button
  plays the picked/current asset via `ctx.audio.playOneShot`.

## Pointers

- Source: `src/modules/sheet-playlist/`
- API: [`@shadowcat/module-sheet-playlist`](/api/ts/modules/_shadowcat_module-sheet-playlist.html)
