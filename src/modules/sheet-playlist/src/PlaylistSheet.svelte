<script lang="ts">
  import { createAssetMeta, getAppContext, setField, Icon, ICONS, Select, SoundVolume, saveOnLeave } from "@shadowcat/ui-kit";
  import { createSubscriber } from "svelte/reactivity";
  import { getPointer, consoleLogger, defaultPlaylistFadeMs, playlistStartGain } from "@shadowcat/core";
  import type { PlaylistEngine, PlaylistMode, PlaylistTrack, AudioChannel, SoundSource } from "@shadowcat/core";
  import { addTrack, removeTrack, moveTrack, setTrack } from "./trackOps";

  const log = consoleLogger();

  // Playlist sheet: edits the playlist engine body. Every scalar field is one `setField`
  // call, made on `change`, or for a number field when it is left; the tracks editor replaces the WHOLE `tracks` array per mutation
  // (`set_pointer` cannot grow arrays — `trackOps` clones, never mutates the store's array).
  let {
    docId,
    systemPrefix,
  }: {
    /** The playlist document this sheet edits (a playlist is never embedded, never parented). */
    docId: string;
    /** The write root for the opaque `system` tree; `enginePrefix`/`namePrefix` derive from it. */
    systemPrefix: string;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  // Reactive subscription bridge: calling subscribe() inside a derived registers a
  // dependency on the document store, so the sheet re-renders after its own confirmed
  // writes (and any other store change) — the sheets-skill invariant.
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  const basePrefix = $derived(systemPrefix.replace(/\/system$/, ""));
  const enginePrefix = $derived(`${basePrefix}/engine`);
  const namePrefix = $derived(`${basePrefix}/name`);
  const tracksPath = $derived(`${enginePrefix}/tracks`);

  const doc = $derived.by(() => {
    subscribe();
    const d = ctx.documents.get(docId);
    return d?.doc_type === "playlist" ? d : undefined;
  });
  const engine = $derived.by((): PlaylistEngine | undefined =>
    doc ? (getPointer(doc, enginePrefix) as PlaylistEngine | undefined) : undefined,
  );
  const readOnly = $derived(!doc || !ctx.canEdit(doc, enginePrefix));
  /** Who may start a playlist may start one of its tracks. */
  const canStart = $derived(ctx.role === "gm");
  /** The volume a track added now gets; a world setting it falls back to is tracked too. */
  const startGain = $derived.by(() => {
    subscribe();
    return engine ? playlistStartGain(engine, ctx.documents) : 1;
  });

  // Each track's asset file name, read from the asset's metadata; the asset button and the name field's
  // placeholder show it, and "Untitled track" while it loads or when the asset is gone.
  const assetMeta = createAssetMeta();
  $effect(() => {
    assetMeta.request((engine?.tracks ?? []).map((track) => track.asset));
  });

  /** The label for a track's asset: its file name, else the "Untitled track" text. Never the asset id.
   * @param asset The track's asset id.
   * @returns The label text.
   * @example
   * ```
   * // private helper; rendered as the asset button text and the name placeholder
   * ```
   */
  function assetLabel(asset: string): string {
    return assetMeta.fileName(asset) ?? t("audio.untitledTrack");
  }

  /** Playback-mode options for the mode select (wire snake_case value → i18n label key). */
  const MODES: {
    /** The wire value. */
    value: PlaylistMode;
    /** The label's i18n key. */
    label: string;
  }[] = [
    { value: "sequential", label: "sheetPlaylist.modeSequential" },
    { value: "shuffle", label: "sheetPlaylist.modeShuffle" },
    { value: "soundboard", label: "sheetPlaylist.modeSoundboard" },
  ];
  /** Mixer-channel options for the channel select. */
  const CHANNELS: {
    /** The wire value. */
    value: AudioChannel;
    /** The label's i18n key. */
    label: string;
  }[] = [
    { value: "music", label: "sheetPlaylist.channelMusic" },
    { value: "ambience", label: "sheetPlaylist.channelAmbience" },
    { value: "sfx", label: "sheetPlaylist.channelSfx" },
  ];

  /** The longest fade, seconds (server: `MAX_PLAYLIST_FADE_MS`). */
  const MAX_FADE_SECS = 10;
  /** The two fades a playlist and each of its tracks has, with their label keys. */
  const FADES = [
    { field: "fadeInMs", id: "fade-in", label: "sheetPlaylist.fadeIn", own: "sheetPlaylist.fadeInSeconds", track: "sheetPlaylist.trackFadeIn" },
    { field: "fadeOutMs", id: "fade-out", label: "sheetPlaylist.fadeOut", own: "sheetPlaylist.fadeOutSeconds", track: "sheetPlaylist.trackFadeOut" },
  ] as const;

  /** A stored time as the fade fields show it.
   * @param ms The time, ms; nothing when none is set.
   * @returns The time in seconds with one decimal; empty when none is set.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s fade cases
   * ```
   */
  function fadeText(ms: number | null | undefined): string {
    return ms == null ? "" : (ms / 1000).toFixed(1);
  }

  /** What a fade field's text means.
   * @param typed The number field's text, in seconds.
   * @returns The time, ms, held to 0 and the longest fade; `null` for an emptied field, which sets none.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s fade cases
   * ```
   */
  function fadeMs(typed: string): number | null {
    if (typed === "") return null;
    return Math.round(Math.min(MAX_FADE_SECS, Math.max(0, Number(typed))) * 10) * 100;
  }

  /** Apply a partial edit to one track as a whole-array write.
   * @param i The track index.
   * @param patch The fields to change.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s field-edit cases
   * ```
   */
  function patchTrack(i: number, patch: Partial<PlaylistTrack>): void {
    // A field left because another user removed its row has no track to write.
    if (!engine || i >= engine.tracks.length) return;
    const next = setTrack(engine.tracks, i, { ...engine.tracks[i], ...patch });
    setField(ctx, docId, tracksPath, engine.tracks, next);
  }

  /** Open the asset picker scoped to the audio kind and assign the pick to the track.
   * @param i The track index.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s picker case
   * ```
   */
  async function pickAsset(i: number): Promise<void> {
    const picked = await ctx.pickAsset({ kind: "audio" });
    if (typeof picked !== "string") return;
    // The array can shrink (or reorder) during the await — `PlaylistTrack` carries no stable
    // id, so an index-based re-check is the strongest guard available: if the index no
    // longer names a row, the write is aborted silently rather than spreading the patch into
    // whatever now sits there (an index shift, not a value conflict, so OCC never catches it).
    if (!engine || i >= engine.tracks.length) {
      log.debug("pickAsset: track index no longer exists, dropping the pick", { i });
      return;
    }
    patchTrack(i, { asset: picked });
  }

  /** The sound a track is, as its volume slider and its preview name it.
   * @param i The track index.
   * @returns The source.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s volume cases
   * ```
   */
  function sourceOf(i: number): SoundSource {
    return { asset: engine?.tracks[i].asset ?? "", playlist: docId, trackIndex: i };
  }

  /** Start one track for everyone through the server transport: a sequential or shuffle playlist goes
   * on from it, a soundboard plays it beside its other sounds. Unlike the preview button, this is
   * shared playback, not a local one-shot; it is a performance action, not a document edit, so it
   * carries no edit gate.
   * @param i The track index.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s play-for-everyone case
   * ```
   */
  function playForEveryone(i: number): void {
    ctx.audio.transport({ type: "play", playlist: docId, asset: null, track_index: i, channel: null, gain: null, loop: null });
  }

  /** Save the playlist's starting volume; an emptied field follows the world's again.
   * @param typed The number field's text, in percent.
   * @returns `false`, so the field shows the volume in force and not the text as typed.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s starting-volume cases
   * ```
   */
  function setStartGain(typed: string): false {
    if (!engine) return false;
    const gain = typed === "" ? null : Math.min(1, Math.max(0, Number(typed) / 100));
    setField(ctx, docId, `${enginePrefix}/startGain`, engine.startGain ?? null, gain);
    return false;
  }

  /** Save one of the playlist's own fades; an emptied field follows the channel's default again.
   * @param field Which fade.
   * @param typed The number field's text, in seconds.
   * @returns `false`, so the field shows the time in force and not the text as typed.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s fade cases
   * ```
   */
  function setFade(field: (typeof FADES)[number]["field"], typed: string): false {
    if (!engine) return false;
    setField(ctx, docId, `${enginePrefix}/${field}`, engine[field] ?? null, fadeMs(typed));
    return false;
  }

  /** A volume as the starting-volume field shows it.
   * @param gain The volume, `0..=1`.
   * @returns The whole percent.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s starting-volume cases
   * ```
   */
  function percent(gain: number): string {
    return String(Math.round(gain * 100));
  }

  /** Open the asset picker and append a track for the pick. Pick-first because
   * `PlaylistEngine::validate` rejects a track with an empty asset id, so the sheet can never
   * stage an unassigned row — a cancelled pick simply adds nothing.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s add cases
   * ```
   */
  async function addTrackPicked(): Promise<void> {
    const picked = await ctx.pickAsset({ kind: "audio" });
    if (typeof picked !== "string" || !engine) return;
    setField(ctx, docId, tracksPath, engine.tracks, addTrack(engine.tracks, picked, startGain));
  }
</script>

{#if doc && engine}
  <div class="sheet-header">
    <input
      type="text"
      data-testid="playlist-name"
      aria-label={t("sheetPlaylist.name")}
      value={doc.name ?? ""}
      disabled={readOnly}
      onchange={(e) => setField(ctx, docId, namePrefix, doc.name ?? null, (e.currentTarget as HTMLInputElement).value)}
    />
  </div>

  <div class="fields">
    <label>
      {t("sheetPlaylist.mode")}
      <Select
        label={t("sheetPlaylist.mode")}
        options={MODES.map((m) => ({ value: m.value, label: t(m.label) }))}
        value={engine.mode}
        onchange={(picked) => setField(ctx, docId, `${enginePrefix}/mode`, engine.mode, picked)}
        testid="playlist-mode"
        disabled={readOnly}
      />
    </label>

    <label>
      {t("sheetPlaylist.channel")}
      <Select
        label={t("sheetPlaylist.channel")}
        options={CHANNELS.map((c) => ({ value: c.value, label: t(c.label) }))}
        value={engine.channel}
        onchange={(picked) => setField(ctx, docId, `${enginePrefix}/channel`, engine.channel, picked)}
        testid="playlist-channel"
        disabled={readOnly}
      />
    </label>

    <label class="unit-field">
      {t("sheetPlaylist.startGain")}
      <input
        type="number"
        min="0"
        max="100"
        step="5"
        data-testid="playlist-start-gain"
        disabled={readOnly}
        use:saveOnLeave={{ target: docId, value: percent(startGain), save: (_, typed) => setStartGain(typed) }}
      />
      %
    </label>

    {#each FADES as fade (fade.field)}
      {@const shown = fadeText(engine[fade.field] ?? defaultPlaylistFadeMs(engine.channel))}
      <label class="unit-field">
        {t(fade.label)}
        <input
          type="number"
          min="0"
          max={MAX_FADE_SECS}
          step="0.1"
          data-testid="playlist-{fade.id}"
          aria-label={t(fade.own)}
          disabled={readOnly}
          use:saveOnLeave={{ target: docId, value: shown, save: (_, typed) => setFade(fade.field, typed) }}
        />
        {t("sheetPlaylist.seconds")}
      </label>
    {/each}
  </div>

  <h3 class="section-title">{t("sheetPlaylist.tracks")}</h3>
  <ul data-testid="playlist-tracks">
    {#each engine.tracks as track, i (i)}
      <li class="track-row" data-testid="track-row" data-track-index={i}>
        <button
          type="button"
          data-testid="track-asset"
          aria-label={t("sheetPlaylist.trackAsset", { n: i + 1 })}
          disabled={readOnly}
          onclick={() => void pickAsset(i)}
        >
          {assetLabel(track.asset)}
        </button>
        <button
          type="button"
          data-testid="track-preview"
          aria-label={t("sheetPlaylist.trackPreview", { n: i + 1 })}
          onclick={() => ctx.audio.playOneShot(track.asset, { preview: true, channel: engine.channel, gain: track.gain, source: sourceOf(i) })}
        ><Icon svg={ICONS.play} /> {t("sheetPlaylist.preview")}</button>
        {#if canStart}
          <button
            type="button"
            data-testid="track-trigger"
            aria-label={t("sheetPlaylist.trackTrigger", { n: i + 1 })}
            onclick={() => playForEveryone(i)}
          ><Icon svg={ICONS.play} /> {t("sheetPlaylist.trigger")}</button>
        {/if}
        <input
          type="text"
          data-testid="track-name"
          aria-label={t("sheetPlaylist.trackName", { n: i + 1 })}
          disabled={readOnly}
          value={track.name ?? ""}
          placeholder={assetLabel(track.asset)}
          onchange={(e) => patchTrack(i, { name: (e.currentTarget as HTMLInputElement).value || null })}
        />
        <SoundVolume source={sourceOf(i)} name={t("sheetPlaylist.trackN", { n: i + 1 })} arrived={track.gain} testid="track" />
        <span class="fields">
          {#each FADES as fade (fade.field)}
            <label class="unit-field">
              {t(fade.label)}
              <input
                type="number"
                min="0"
                max={MAX_FADE_SECS}
                step="0.1"
                data-testid="track-{fade.id}"
                aria-label={t(fade.track, { n: i + 1 })}
                disabled={readOnly}
                placeholder={fadeText(engine[fade.field] ?? defaultPlaylistFadeMs(engine.channel))}
                use:saveOnLeave={{ target: `${docId}#${i}`, value: fadeText(track[fade.field]), save: (_, typed) => patchTrack(i, { [fade.field]: fadeMs(typed) }) }}
              />
              {t("sheetPlaylist.seconds")}
            </label>
          {/each}
        </span>
        <label class="track-check">
          <input
            type="checkbox"
            data-testid="track-loop"
            aria-label={t("sheetPlaylist.trackLoop", { n: i + 1 })}
            disabled={readOnly}
            checked={track.loop}
            onchange={(e) => patchTrack(i, { loop: (e.currentTarget as HTMLInputElement).checked })}
          />
          {t("sheetPlaylist.loop")}
        </label>
        <label class="track-check">
          <input
            type="checkbox"
            data-testid="track-synced"
            aria-label={t("sheetPlaylist.trackSynced", { n: i + 1 })}
            disabled={readOnly}
            checked={track.synced}
            onchange={(e) => patchTrack(i, { synced: (e.currentTarget as HTMLInputElement).checked })}
          />
          {t("sheetPlaylist.synced")}
        </label>
        <button
          type="button"
          data-testid="track-up"
          aria-label={t("sheetPlaylist.trackUp", { n: i + 1 })}
          disabled={readOnly || i === 0}
          onclick={() => engine && setField(ctx, docId, tracksPath, engine.tracks, moveTrack(engine.tracks, i, -1))}
        ><Icon svg={ICONS.arrowUp} /></button>
        <button
          type="button"
          data-testid="track-down"
          aria-label={t("sheetPlaylist.trackDown", { n: i + 1 })}
          disabled={readOnly || i === engine.tracks.length - 1}
          onclick={() => engine && setField(ctx, docId, tracksPath, engine.tracks, moveTrack(engine.tracks, i, 1))}
        ><Icon svg={ICONS.arrowDown} /></button>
        <button
          type="button"
          data-testid="track-remove"
          aria-label={t("sheetPlaylist.trackRemove", { n: i + 1 })}
          disabled={readOnly}
          onclick={() => engine && setField(ctx, docId, tracksPath, engine.tracks, removeTrack(engine.tracks, i))}
        ><Icon svg={ICONS.close} /></button>
      </li>
    {/each}
  </ul>
  {#if !readOnly}
    <button
      type="button"
      data-testid="playlist-add-track"
      onclick={() => void addTrackPicked()}
    >{t("sheetPlaylist.addTrack")}</button>
  {/if}
{:else}
  <p>{t("sheetPlaylist.missing")}</p>
{/if}

<style lang="scss">
  .section-title { margin-block-start: var(--gap-section); }
  /* Fields wrap onto further lines, each with its label and unit. */
  .fields {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  /* A track's controls wrap onto further lines inside a narrow window instead of overflowing it. */
  .track-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  /* The space that tells one track's wrapped lines from the next track's. */
  .track-row + .track-row {
    margin-block-start: var(--gap-section);
  }
  .track-check,
  .unit-field {
    display: inline-flex;
    align-items: center;
    gap: var(--gap-group);
  }
  .unit-field input {
    inline-size: 5em;
  }
  @media (pointer: coarse) {
    .track-check {
      min-block-size: 44px;
    }
  }
</style>
