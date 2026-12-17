<script lang="ts">
  import { createAssetMeta, getAppContext, setField, Icon, ICONS, Select } from "@shadowcat/ui-kit";
  import { createSubscriber } from "svelte/reactivity";
  import { getPointer, consoleLogger } from "@shadowcat/core";
  import type { PlaylistEngine, PlaylistMode, PlaylistTrack, AudioChannel, WorldSettingsEngine } from "@shadowcat/core";
  import { addTrack, removeTrack, moveTrack, setTrack } from "./trackOps";

  const log = consoleLogger();

  // Playlist sheet: edits the playlist engine body. Every scalar field is one `setField`
  // call on `change`; the tracks editor replaces the WHOLE `tracks` array per mutation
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

  /** Apply a partial edit to one track as a whole-array write.
   * @param i The track index.
   * @param patch The fields to change.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s field-edit cases
   * ```
   */
  function patchTrack(i: number, patch: Partial<PlaylistTrack>): void {
    if (!engine) return;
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

  /** Start one track of a Soundboard playlist through the server transport, so every client
   * hears it and it leaves the now-playing list when it ends. Unlike the preview button, this
   * is shared playback, not a local one-shot; it is a performance action, not a document edit,
   * so it carries no edit gate.
   * @param i The track index.
   * @example
   * ```
   * // private handler; exercised through `PlaylistSheet.test.ts`'s trigger case
   * ```
   */
  function triggerTrack(i: number): void {
    ctx.audio.transport({ type: "play", playlist: docId, asset: null, track_index: i, channel: null, gain: null, loop: null });
  }

  /** The world's starting gain (0 to 1) for a track added to this playlist's channel; 1 when the
   * world sets none. Read when a track is added, so changing it never touches existing tracks.
   * @returns The starting gain.
   * @example
   * ```
   * // private helper; exercised through `PlaylistSheet.test.ts`'s starting-volume case
   * ```
   */
  function startGain(): number {
    if (!engine) return 1;
    const audio = (ctx.documents.query("world-settings")[0]?.engine as WorldSettingsEngine | undefined)?.audio;
    const leaf = { music: audio?.musicStartGain, ambience: audio?.ambienceStartGain, sfx: audio?.sfxStartGain }[engine.channel];
    return leaf ?? 1;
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
    setField(ctx, docId, tracksPath, engine.tracks, addTrack(engine.tracks, picked, startGain()));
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

  <label>
    {t("sheetPlaylist.fade")}
    <input
      type="number"
      min="0"
      max="10000"
      step="100"
      data-testid="playlist-fade"
      aria-label={t("sheetPlaylist.fade")}
      disabled={readOnly}
      value={engine.fadeMs}
      onchange={(e) => setField(ctx, docId, `${enginePrefix}/fadeMs`, engine.fadeMs, Number((e.currentTarget as HTMLInputElement).value))}
    />
  </label>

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
          onclick={() => ctx.audio.playOneShot(track.asset, { preview: true })}
        ><Icon svg={ICONS.play} /></button>
        {#if engine.mode === "soundboard"}
          <button
            type="button"
            data-testid="track-trigger"
            aria-label={t("sheetPlaylist.trackTrigger", { n: i + 1 })}
            onclick={() => triggerTrack(i)}
          >{t("sheetPlaylist.trigger")}</button>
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
        <input
          type="number"
          min="0"
          max="100"
          step="5"
          data-testid="track-gain"
          aria-label={t("sheetPlaylist.trackGain", { n: i + 1 })}
          disabled={readOnly}
          value={Math.round(track.gain * 100)}
          onchange={(e) => patchTrack(i, { gain: Math.min(1, Math.max(0, Number((e.currentTarget as HTMLInputElement).value) / 100)) })}
        />
        <output data-testid="track-gain-unit">%</output>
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
  /* A track's controls wrap onto further lines inside a narrow window instead of overflowing it. */
  .track-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .track-check {
    display: inline-flex;
    align-items: center;
    gap: var(--gap-group);
  }
  @media (pointer: coarse) {
    .track-check {
      min-block-size: 44px;
    }
  }
</style>
