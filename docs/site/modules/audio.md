# audio

## Purpose

The Audio panel: channel gain/mute sliders (kept with the user's account), the GM-only "now playing" transport
(pause/resume/stop/next/prev/seek, plus stop-all), one volume slider with a reset and a personal mute for each
playing sound, a recently played list with replay, and the playlists list with live search, per-row Play
(Play all for a soundboard), Create/Delete, and open-sheet. A playlist row's "…" button, right click and long
press open a menu with Delete.

## Contributions

| Id | Contract | Component | Meta |
|---|---|---|---|
| `audio:panel` | `shadowcat.panel` | `AudioPanel` | order 4, launcher-closed, icon `audio` |
| `audio:settings` | `shadowcat.settings-section` | `AudioSettings` | the size of the recently played list, 0 to 10 |

## Contracts & seams

- **Requires** `shadowcat.panel` (`PANEL_CONTRACT`) and the settings section contract; depends on `core-ui`.
- A playlist has one of three modes: soundboard, sequential or shuffle. Sequential and shuffle play on
  to the next track when the current one ends, and start over after the last track. The server does this
  itself while anybody is in the world; a paused track does not move on and a looping track repeats. A
  track's loop setting repeats that track in every mode. Stopping a track never starts another; Previous and
  Next move a playing, looping or paused track of a sequential or shuffle playlist. A soundboard plays the
  sound a person triggers once, and its Play all button starts every sound at once, each with its own loop
  setting. Thirty seconds after the last person leaves, every active sound stops; coming back sooner keeps
  them. When somebody enters a world whose sounds were stopped (also after a server restart), the active
  scene's background audio starts again and everything else stays stopped.
- A scene's background audio is a list (`SceneEngine.backgroundAudio`) of single sounds and playlists, each with
  its own volume, set in the world settings under Scene. The whole list plays on the ambience channel while
  the scene is the active scene and stops when the scene is left; sounds and playlists the GM started by hand
  keep playing. A sequential or shuffle playlist on the list that the GM is already playing by hand is not started a second
  time: it goes on (and resumes if it was paused), stays the GM's and keeps playing after the scene. Of a soundboard, the sounds the GM is
  not already playing start. A single sound always loops; a playlist follows its own mode, and its volume applies on top of
  each track's own volume for every track it plays. When another scene becomes active, every item on its list that is not
  playing starts, and an item that is playing keeps playing without starting over and takes the next scene's
  volume; one the GM paused resumes from where it stopped. A change to the active scene's list is heard right away (an added item starts, a removed one
  stops, a changed volume applies to that item only), also after an undo, an import or a module's write. While the session is paused together with its audio, a background that starts
  waits for the resume, and sounds the GM started or resumed by hand keep playing. A world plays at most 16 sounds at once and background sounds count: the ones that do
  not fit do not start and the GM sees a notice, and a soundboard's Play all starts as many as fit and says so.
- What a listener hears when they are late. Music and ambience play from the beginning for each listener
  however late their browser loads the sound; nothing pulls them to the shared position. When a playlist moves on by itself,
  each listener finishes the track they are hearing, then hears the next ones in order, each in full (a listener may
  be behind by any number of tracks), with the fades of those tracks between them. To make that possible the shared audio state
  also remembers the sounds that reached their end by the server's clock and the track that followed each (`AudioStateEngine.finished`,
  at most 64, the oldest forgotten first; a sound effect, and a soundboard's sound on any channel, is
  forgotten once twice its length and the Effect wait have passed, so a world that plays many short sounds keeps its
  changes small, and only a listener whose files load very slowly can lose the end of one, or a later effect of a sequential
  effects playlist; Stop all and the world standing empty clear them). The sounds of a soundboard, and single sounds, never wait for
  each other, and a sound whose file cannot be loaded holds nothing up. A playlist track with **Synced** ticked
  (off by default) keeps everyone at the same point: a late or entering listener hears it from the shared position,
  and when it starts it starts at once for everyone, a listener still behind included. Stop, Stop all, Pause, Next,
  Previous and a scene change reach every listener at once and drop what a listener still had to hear; Resume goes on
  from where each listener was, however long the pause; Seek puts every listener at that point. Starting a sequential or shuffle playlist by hand takes over at once for every
  listener in the same way: whatever that playlist still has to play is dropped, and the new track comes in with the
  fades below. Stop all stays available to the GM
  when nothing is listed as playing, because a late listener may still hear a sound the server has finished with. Ticking Synced on a playing track brings
  everyone to the shared position; clearing it leaves each listener where they are. Ticking Loop on a playing track goes on
  from where each listener is; it repeats without a gap once the browser has loaded the whole file, and with a short gap when
  that cannot be loaded; clearing it lets each listener finish the pass they are hearing before the next track follows. Sound effects (the effects
  channel and the interface channel, and one-shot sounds other than a preview the GM plays for themself) play from their
  start when the listener's browser has them ready within the **Effect wait** after the trigger (also when the server has already
  finished with them), and are not heard by a listener who is ready later; effects overlap and none waits for another. A music or
  ambience track replayed from Recently played has no wait. The wait is a world setting in seconds
  (Game settings, Audio, default 5) that reaches every listener without a reload. A looping effect has no wait limit.
  A scene background's single sounds follow the music rule; the tracks of a background playlist follow their own Synced setting.
- Every playlist has a **Fade in** and a **Fade out** time, 0 to 10 seconds: 2 seconds each on the music and
  ambience channels and 0 on effects until the GM sets another. Each track can have its own two times and follows the
  playlist while they are blank. When one track of a sequential or shuffle playlist follows another (by itself, by hand, or
  with Next or Previous), the old one fades out over its own Fade out while the new one fades in over its own Fade in, both
  starting together; when a playlist moves on by itself, the next track starts early enough that the old one's fade ends with the
  file. Stop and Stop all fade each track out; Pause and Resume are instant, and a fade a pause interrupts goes
  on after Resume. Each sound of a soundboard fades in at its start and out at its stop and its natural end. A
  looping track fades in once and out when it is stopped or replaced, never at a repeat. A late listener hears the fade in from
  the moment the sound starts for them, and someone who joins a Synced track in the middle starts at the level of
  that point. A fade out takes at most half of a short track and the fade in at most the rest, so
  short tracks still play one after another; when the next track is that short, the fade before it ends by the time that
  track's own fade out begins, so at most two tracks of a playlist sound at once when it moves on by itself. Both times also reach a
  track that is playing when the GM changes them. Background playlists fade the same way; single background sounds, placed sounds and one-shot
  effects never fade. Without Web Audio nothing fades.
- Transport controls render only for `ctx.role === "gm"`; a player sees the now-playing list
  read-only. `ctx.audio.transport` is fire-and-forget — a refusal surfaces as a
  shell-wide toast via `onAudioError`, never a rejected promise.
- Every sound has one volume slider with one reset button (`SoundVolume`, the same one here and in the playlist
  sheet). What it does depends on who moves it. For a person who may edit the playlist, as a GM may, it reads
  **Default** and writes the track's volume (`PlaylistTrack.gain`): everybody without a volume of their own hears the
  change at once wherever that track sounds, also a late listener still on it, and no other track changes. Its reset sets the
  track to the volume it would have if it were added now, the playlist's starting volume. For anybody else it reads
  **Mine** and changes only what they hear; a later change of the default does not move it, and its reset goes back
  to the default. A person whose slider is the default hears the default, whatever own volume they saved before.
- The default of a single sound in a scene's background list is its volume in that list, with the same two roles;
  its reset gives 100%, the volume of a sound added to the list. A sound without a default anybody can edit (a token's sound,
  a short effect), also in Recently played, has the personal slider for everyone.
- Own volumes and mutes (`ctx.audio.setSound`, keyed by asset id) are device-local, persist in the
  `shadowcat.audio` mirror and apply whenever the sound plays again. A background playlist's volume applies on top of an
  own volume too. A mute is always personal, a GM's included: it silences the sound and keeps its volume.
- Channel volumes and mutes (master, music, ambience, effects, interface) are stored with the user's account in
  `ui_state.global.audioChannels` and apply on every device. They are personal for everyone: a GM who changes one
  changes nothing for anybody else. A user who never set them starts at 50% on each
  channel. A volume already saved on the device is taken into the account once, then dropped from the mirror.
- Every sound plays at an even loudness. Import measures its integrated loudness (ITU-R BS.1770-4 / EBU R128)
  and stores a correction in `AssetMeta.loudness_gain_db` (target -16 LUFS, a boost stops 1 dB below full scale);
  the file is not changed. The audio upgrade pass measures sounds uploaded earlier. A sound that cannot be
  measured (silence, under 400 ms) plays with no correction. A mono file is measured as two equal channels, as it
  plays on both speakers. The volumes people set stay between 0 and 100%; the correction is applied on top of
  them, so a boosted sound plays above its slider's full position (tracks, placed sounds, short effects,
  previews and replays alike). Without Web Audio a browser element cannot play above full volume, so only cuts
  apply there. A sound starts once its correction is known, and plays uncorrected when it cannot be loaded; when the
  next track of a playlist waits for its correction, the playing one keeps playing until then. A placed
  mono sound is raised by 3 dB, the loss of a centred mono input through the stereo panner (Web Audio API,
  StereoPannerNode), so it plays as loud as a stereo file of the same measured loudness. When the upgrade pass
  stores a correction, connected clients forget their cached correction for that sound (`asset_changed` with op
  `measured`) and read it from the next play; listings and the stage do not reload.
- Each playlist has a **Starting volume**, the volume a track gets when it is added. Until the GM sets one in the
  playlist sheet it is the world's for the playlist's channel (music, ambience, effects), set in percent under Game
  settings, Audio (default 100%). Changing either later does not change existing tracks.
  All volumes are shown in percent.
- The recently played list (`ctx.audio.recent`, newest first, no duplicates) holds playlist tracks and
  short effects that asked to be listed (`OneShotOptions.recent`, set by VFX and dice sounds); previews and
  token or place sounds are not listed. Replay plays the sound on this device only, at the
  volume this user hears it at. At size 0 the list is
  hidden.
- Delete asks first (`confirmDelete`, from the button or the menu) and is gated by `ctx.canDelete(doc)`, Create by `ctx.canCreate(PLAYLIST_DOC_TYPE)` — never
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
