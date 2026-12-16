<script lang="ts">
  import { getAppContext, Icon, ICONS, Select, setField } from "@shadowcat/ui-kit";
  import { createSubscriber } from "svelte/reactivity";
  import { duckPercent } from "./duckPercent";
  import { gainToSliderPosition, sliderPositionToGain } from "@shadowcat/audio";
  import {
    buildPlaylistDoc,
    getAssetMeta,
    AUDIO_STATE_DOC_TYPE,
    PLAYLIST_DOC_TYPE,
    type AudioChannelId,
    type AudioStateEngine,
    type PlayingTrack,
    type PlaylistEngine,
    type PlaylistTrack,
    type WireAudioOp,
    type WireDocument,
    type WireSearchHit,
    type SubscriptionHandle,
    actorDisplayName,
    resolveTokenActor,
  } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;
  // Reactive subscription bridge: every derived below calls subscribe() before reading the
  // document store (the sheets-skill invariant — a plain read establishes no dependency).
  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));

  /** The token the GM listens as; "" follows the GM's own token. */
  let listenAsChoice = $state("");

  const CHANNELS: AudioChannelId[] = ["master", "music", "ambience", "sfx", "ui"];
  const CHANNEL_LABEL: Record<AudioChannelId, string> = {
    master: "audio.channelMaster",
    music: "audio.channelMusic",
    ambience: "audio.channelAmbience",
    sfx: "audio.channelSfx",
    ui: "audio.channelUi",
  };

  const audioState = $derived.by((): AudioStateEngine | undefined => {
    subscribe();
    return ctx.documents.query(AUDIO_STATE_DOC_TYPE)[0]?.engine as AudioStateEngine | undefined;
  });
  /** Live (unpaused) playing entries — the ONLY DOM-visible playback signal a Playwright
   * spec can assert (it cannot inspect Web Audio internals). */
  const liveCount = $derived((audioState?.playing ?? []).filter((p) => p.pausedAt == null).length);

  // Asset durations in seconds for the seek slider's max, each read from its asset's own metadata
  // the first time an entry for it plays. (A listing fetched once at mount misses an asset created
  // after the panel opened, and a failed read is retried on the next state change.)
  let durations = $state(new Map<string, number>());
  // Each playing asset's original file name, read by the same metadata fetch as the duration;
  // the now-playing row falls back to it when no playlist track name resolves.
  let fileNames = $state(new Map<string, string>());
  const requested = new Set<string>();
  let mounted = true;
  $effect(() => () => {
    mounted = false;
  });
  $effect(() => {
    const assets: string[] = [];
    for (const p of audioState?.playing ?? []) assets.push(p.asset);
    for (const r of ctx.audio.recent) assets.push(r.asset);
    for (const id of assets) {
      if (requested.has(id)) continue;
      requested.add(id);
      void getAssetMeta(id)
        .then((asset) => {
          if (!mounted) return;
          if (asset.original_name) fileNames = new Map(fileNames).set(id, asset.original_name);
          if (asset.duration_ms != null) durations = new Map(durations).set(id, Number(asset.duration_ms) / 1000);
        })
        .catch(() => {
          requested.delete(id);
        });
    }
  });

  // Playlists live search — the ActorsPanel $effect shape (cancel guard, handle capture,
  // server-side docTypes filter as the ONE filter). An empty query skips the search and lists
  // every playlist document the store holds (see `playlists`).
  let query = $state("");
  let hits = $state<WireDocument[]>([]);
  let newName = $state("");
  $effect(() => {
    const q = query.trim();
    if (!q) {
      hits = [];
      return;
    }
    let handle: SubscriptionHandle | null = null;
    let cancelled = false;
    void ctx
      .searchDocuments(q, { limit: 20, docTypes: [PLAYLIST_DOC_TYPE] }, (found: WireSearchHit[]) => {
        if (cancelled) return;
        hits = found.map((h) => h.document);
      })
      .then((h) => {
        if (cancelled) h.unsubscribe();
        else handle = h;
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      handle?.unsubscribe();
    };
  });

  // The rows of the playlist list: search hits for a non-empty query, else every playlist
  // document in the store (read through the subscription bridge so a new playlist appears at once).
  const playlists = $derived.by((): WireDocument[] => {
    subscribe();
    return query.trim() ? hits : ctx.documents.query(PLAYLIST_DOC_TYPE);
  });

  const canCreate = $derived(ctx.canCreate(PLAYLIST_DOC_TYPE));
  const isGm = $derived(ctx.role === "gm");
  // The GM's listen-as picker candidates: every token of the viewed scene, read through the
  // reactive-subscription bridge every other derived read in this panel uses. Only the GM sees the
  // picker (it is rendered under `isGm`), so a candidate's actor name, even for a hidden-identity
  // token, never reaches a player.
  const sceneTokens = $derived.by((): WireDocument[] => {
    subscribe();
    const scene = ctx.viewedSceneId;
    return ctx.documents.query("token").filter((d) => d.parent_id === scene);
  });

  /** The listen-as option label for a scene token: its own name, else its actor's display name,
   * else "Token N" by its position in the list. Never the document id.
   * @param tok The token document.
   * @param index The token's zero-based position in the candidate list.
   * @returns The label text.
   * @example
   * ```
   * // private helper; rendered as the listen-as option text
   * ```
   */
  function tokenLabel(tok: WireDocument, index: number): string {
    if (tok.name) return tok.name;
    const eff = resolveTokenActor(tok, ctx.documents);
    const actorName = eff ? actorDisplayName(eff, "") : "";
    return actorName || t("audio.listenAsToken", { n: index + 1 });
  }

  // Ticks the now-playing position readout at ~1Hz — a plain `ctx.audio.serverNow()` call
  // establishes no Svelte dependency, so without this the readout only re-renders when an
  // unrelated reactive value changes and otherwise freezes between events. Cleared on unmount.
  let positionTick = $state(0);
  $effect(() => {
    const id = setInterval(() => {
      positionTick++;
    }, 1000);
    return () => clearInterval(id);
  });

  /** The entry's current position in seconds (frozen at `pausedAt` when paused), clamped
   * non-negative.
   * @param p The playing entry.
   * @returns Seconds from the track start.
   * @example
   * ```
   * // private helper; rendered as the now-playing position readout
   * ```
   */
  function positionSecs(p: PlayingTrack): number {
    void positionTick; // establishes the reactive dependency that ticks this readout live
    return Math.max(0, ((p.pausedAt ?? ctx.audio.serverNow()) - p.startedAt) / 1000);
  }

  /** The `m:ss` readout for a playing entry.
   * @param p The playing entry.
   * @returns The formatted position.
   * @example
   * ```
   * // private helper; rendered as the now-playing position readout
   * ```
   */
  function positionLabel(p: PlayingTrack): string {
    const secs = positionSecs(p);
    return `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, "0")}`;
  }

  /** The now-playing row's display name: the playing playlist track's own `name` when it has
   * one, else the asset's original file name, else the "Untitled track" label. Never the asset id.
   * @param p The playing entry.
   * @returns The display string.
   * @example
   * ```
   * // private helper; rendered through the now-playing list
   * ```
   */
  function displayName(p: PlayingTrack): string {
    subscribe();
    const playlist = p.playlist == null ? undefined : (ctx.documents.get(p.playlist)?.engine as PlaylistEngine | undefined);
    const track: PlaylistTrack | undefined = playlist?.tracks?.[p.trackIndex ?? -1];
    return track?.name || fileNames.get(p.asset) || t("audio.untitledTrack");
  }

  /** A playlist track and the document that holds it. */
  interface SourceTrack {
    /** The playlist document. */
    doc: WireDocument;
    /** The track the playing entry came from. */
    track: PlaylistTrack;
    /** The track's current index in the playlist. */
    index: number;
  }

  /** The playlist track a playing entry came from, with its document. The entry remembers the
   * index the track had when it started; a track moved within the playlist since is found again by
   * its asset, the nearest one when several tracks share it.
   * @param p The playing entry.
   * @returns The document, track and current index, or `undefined` for a direct play, a deleted
   *   playlist, or a playlist that no longer holds the playing asset.
   * @example
   * ```
   * // private helper; rendered as the Default slider's presence and value
   * ```
   */
  function sourceTrack(p: PlayingTrack): SourceTrack | undefined {
    subscribe();
    if (p.playlist == null) return undefined;
    const doc = ctx.documents.get(p.playlist);
    const tracks = (doc?.engine as PlaylistEngine | undefined)?.tracks ?? [];
    let index = -1;
    tracks.forEach((track, i) => {
      if (track.asset === p.asset && (index < 0 || Math.abs(i - p.trackIndex) < Math.abs(index - p.trackIndex))) index = i;
    });
    return doc && index >= 0 ? { doc, track: tracks[index], index } : undefined;
  }

  /** Save a volume to the playlist track a playing sound came from, and move the playing sound to
   * it at once (the playlist edit alone only affects the next play of the track). A background entry
   * plays at the track's volume times its list item's volume (`backgroundGain`), so the moved
   * volume keeps that factor.
   * @param p The playing entry.
   * @param gain The new default volume, `0..=1`.
   * @example
   * ```
   * // private handler; exercised through `AudioPanel.test.ts`'s default-volume case
   * ```
   */
  function setDefaultGain(p: PlayingTrack, gain: number): void {
    const source = sourceTrack(p);
    if (!source) return;
    setField(ctx, source.doc.id, `/engine/tracks/${source.index}/gain`, source.track.gain, gain);
    playOp({ type: "set_gain", id: p.id, gain: gain * (p.backgroundGain ?? 1) });
  }

  /** The display name of a recently played sound: its asset's original file name.
   * @param asset The asset id.
   * @returns The name, or the "Untitled track" label while the name is unknown.
   * @example
   * ```
   * // private helper; rendered in the recently played list
   * ```
   */
  function recentName(asset: string): string {
    return fileNames.get(asset) || t("audio.untitledTrack");
  }

  /** Send a GM `play` transport op for a playlist, with every override absent.
   * @param id The playlist document id.
   * @example
   * ```
   * // private handler; exercised through `AudioPanel.test.ts`'s playlist-row cases
   * ```
   */
  function play(id: string): void {
    ctx.audio.transport({ type: "play", playlist: id, asset: null, track_index: null, channel: null, gain: null, loop: null });
  }

  /** Create a playlist document from the name field and dispatch it (owner = this user, so
   * the creator manages their own playlist), then open its sheet — creating a playlist takes
   * you straight to its track editor.
   * @example
   * ```
   * // private handler; exercised through `AudioPanel.test.ts`'s create case
   * ```
   */
  function createPlaylist(): void {
    const name = newName.trim();
    if (!name) return;
    const doc = buildPlaylistDoc(
      ctx.world,
      name,
      { tracks: [], mode: "sequential", channel: "music", fadeMs: 0 },
      { owner: ctx.selfId },
    );
    ctx.dispatchIntent([{ op: "create", doc }]);
    ctx.openDocument({ docId: doc.id });
    newName = "";
  }

  /** Dispatch a delete of a playlist document (gated on `ctx.canDelete` at render).
   * @param doc The playlist document to delete.
   * @example
   * ```
   * // private handler; exercised through `AudioPanel.test.ts`'s delete-gating case
   * ```
   */
  function deletePlaylist(doc: WireDocument): void {
    ctx.dispatchIntent([{ op: "delete", doc }]);
  }

  /** Send a row-scoped or global transport op.
   * @param op The transport op.
   * @example
   * ```
   * // private handler; exercised through `AudioPanel.test.ts`'s transport cases
   * ```
   */
  function playOp(op: WireAudioOp): void {
    ctx.audio.transport(op);
  }
</script>

{#snippet ownControls(prefix: string, asset: string, arrived: number)}
  {@const own = ctx.audio.sounds[asset]}
  <span class="sound-controls">
    <button
      type="button"
      data-testid={`${prefix}-own-mute`}
      aria-label={t(own?.muted ? "audio.unmuteSound" : "audio.muteSound")}
      onclick={() => ctx.audio.setSound(asset, { muted: !own?.muted })}><Icon svg={own?.muted ? ICONS.muted : ICONS.audio} /></button
    >
    <label class="gain-field">
      {t("audio.ownGain")}
      <input
        type="range"
        min="0"
        max="1"
        step="0.05"
        data-testid={`${prefix}-own-gain`}
        value={gainToSliderPosition(own?.gain ?? arrived)}
        onchange={(e) => ctx.audio.setSound(asset, { gain: sliderPositionToGain(Number((e.currentTarget as HTMLInputElement).value)) })}
      />
      <output data-testid={`${prefix}-own-gain-value`}>{duckPercent(own?.gain ?? arrived)}%</output>
    </label>
    <button type="button" data-testid={`${prefix}-own-reset`} disabled={own?.gain === undefined} onclick={() => ctx.audio.setSound(asset, { gain: null })}
      >{t("audio.reset")}</button
    >
  </span>
{/snippet}

<section class="audio-panel" data-testid="audio-panel" data-audio-playing={liveCount}>
  <p class="duck-gain" data-testid="duck-gain" data-duck-gain={ctx.audio.duck.gain}>
    {t("audio.duckGain", { percent: duckPercent(ctx.audio.duck.gain) })}
  </p>
  <h3 class="section-title">{t("audio.channelsTitle")}</h3>
  <div class="channel-list">
    {#each CHANNELS as id (id)}
      <div class="channel-row">
        <label class="channel-label">
          {t(CHANNEL_LABEL[id])}
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            data-testid={`channel-gain-${id}`}
            aria-label={t("audio.channelGainFor", { channel: t(CHANNEL_LABEL[id]) })}
            value={gainToSliderPosition(ctx.audio.channels[id].gain)}
            onchange={(e) =>
              ctx.audio.setChannel(id, { gain: sliderPositionToGain(Number((e.currentTarget as HTMLInputElement).value)) })}
          />
        </label>
        <output class="channel-value" data-testid={`channel-value-${id}`}>{duckPercent(ctx.audio.channels[id].gain)}%</output>
        <button
          type="button"
          data-testid={`channel-mute-${id}`}
          aria-label={t(ctx.audio.channels[id].muted ? "audio.unmuteChannel" : "audio.muteChannel", { channel: t(CHANNEL_LABEL[id]) })}
          onclick={() => ctx.audio.setChannel(id, { muted: !ctx.audio.channels[id].muted })}
        ><Icon svg={ctx.audio.channels[id].muted ? ICONS.muted : ICONS.audio} /></button>
      </div>
    {/each}
  </div>

  {#if isGm}
    <label class="listen-as">
      {t("audio.listenAs")}
      <Select
        label={t("audio.listenAs")}
        options={[{ value: "", label: t("audio.listenAsOwn") }, ...sceneTokens.map((tok, i) => ({ value: tok.id, label: tokenLabel(tok, i) }))]}
        value={listenAsChoice}
        onchange={(picked) => {
        listenAsChoice = picked;
        ctx.audio.listenAs(picked || null);
        }}
        testid="audio-listen-as"
      />
    </label>
  {/if}

  <h3 class="section-title">{t("audio.nowPlaying")}</h3>
  <ul class="now-playing">
    {#each audioState?.playing ?? [] as p (p.id)}
      <li data-testid="playing-row" data-playing-id={p.id}>
        <span class="playing-name">{displayName(p)}</span>
        <span class="playing-pos">{positionLabel(p)}</span>
        {@render ownControls("playing", p.asset, p.gain)}
        {#if isGm}
          {#if p.pausedAt == null}
            <button type="button" data-testid="playing-pause" onclick={() => playOp({ type: "pause", id: p.id })}>{t("audio.pause")}</button>
          {:else}
            <button type="button" data-testid="playing-resume" onclick={() => playOp({ type: "resume", id: p.id })}>{t("audio.resume")}</button>
          {/if}
          <button type="button" data-testid="playing-stop" onclick={() => playOp({ type: "stop", id: p.id })}>{t("audio.stop")}</button>
          <button type="button" data-testid="playing-prev" onclick={() => playOp({ type: "prev", id: p.id })}>{t("audio.prev")}</button>
          <button type="button" data-testid="playing-next" onclick={() => playOp({ type: "next", id: p.id })}>{t("audio.next")}</button>
          <input
            type="range"
            min="0"
            max={Math.max(durations.get(p.asset) ?? 0, positionSecs(p) + 60)}
            step="1"
            data-testid="playing-seek"
            aria-label={t("audio.seek")}
            value={positionSecs(p)}
            onchange={(e) =>
              playOp({ type: "seek", id: p.id, position_ms: Math.round(Number((e.currentTarget as HTMLInputElement).value) * 1000) })}
          />
          {@const source = sourceTrack(p)}
          {#if source && ctx.canEdit(source.doc, "/engine/tracks")}
            <label class="gain-field">
              {t("audio.defaultGain")}
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                data-testid="playing-default-gain"
                value={gainToSliderPosition(source.track.gain)}
                onchange={(e) => setDefaultGain(p, sliderPositionToGain(Number((e.currentTarget as HTMLInputElement).value)))}
              />
              <output data-testid="playing-default-gain-value">{duckPercent(source.track.gain)}%</output>
            </label>
          {/if}
          <label class="gain-field">
            {t("audio.nowGain")}
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              data-testid="playing-gain"
              value={gainToSliderPosition(p.gain)}
              onchange={(e) =>
                playOp({ type: "set_gain", id: p.id, gain: sliderPositionToGain(Number((e.currentTarget as HTMLInputElement).value)) })}
            />
            <output data-testid="playing-gain-value">{duckPercent(p.gain)}%</output>
          </label>
        {/if}
      </li>
    {/each}
  </ul>
  {#if (audioState?.playing.length ?? 0) === 0}
    <p class="empty-line" data-testid="playing-empty">{t("audio.nothingPlaying")}</p>
  {/if}
  {#if isGm && (audioState?.playing.length ?? 0) > 0}
    <button type="button" data-testid="stop-all" onclick={() => playOp({ type: "stop_all" })}>{t("audio.stopAll")}</button>
  {/if}

  {#if ctx.audio.recentSize > 0}
    <h3 class="section-title">{t("audio.recent")}</h3>
    <ul class="recent-list">
      {#each ctx.audio.recent as r (r.asset)}
        <li data-testid="recent-row" data-recent-asset={r.asset}>
          <span class="playing-name">{recentName(r.asset)}</span>
          {@render ownControls("recent", r.asset, r.gain)}
          <button
            type="button"
            data-testid="recent-replay"
            onclick={() => ctx.audio.playOneShot(r.asset, { channel: r.channel, gain: r.gain })}>{t("audio.replay")}</button
          >
        </li>
      {/each}
    </ul>
    {#if ctx.audio.recent.length === 0}
      <p class="empty-line" data-testid="recent-empty">{t("audio.noRecent")}</p>
    {/if}
  {/if}

  <h3 class="section-title">{t("audio.playlists")}</h3>
  <input type="search" data-testid="playlists-search" aria-label={t("audio.search")} placeholder={t("audio.search")} bind:value={query} />
  <ul class="playlists">
    {#each playlists as hit (hit.id)}
      <li data-testid="playlist-row" data-playlist-id={hit.id}>
        <span>{hit.name ?? hit.id}</span>
        {#if isGm}
          {#if (hit.engine as PlaylistEngine | undefined)?.mode === "soundboard"}
            <button type="button" data-testid="playlist-play-all" onclick={() => play(hit.id)}>{t("audio.playAll")}</button>
          {:else}
            <button type="button" data-testid="playlist-play" onclick={() => play(hit.id)}>{t("audio.play")}</button>
          {/if}
        {/if}
        {#if ctx.canDelete(hit)}
          <button type="button" data-testid="playlist-delete" onclick={() => deletePlaylist(hit)}>{t("audio.delete")}</button>
        {/if}
        <button type="button" data-testid="playlist-open" onclick={() => ctx.openDocument({ docId: hit.id })}>{t("audio.open")}</button>
      </li>
    {/each}
  </ul>
  {#if playlists.length === 0 && !query.trim()}
    <p class="empty-line" data-testid="playlists-empty">{t("audio.noPlaylists")}</p>
  {/if}
  {#if canCreate}
    <input type="text" data-testid="playlists-name" aria-label={t("audio.newPlaylistName")} placeholder={t("audio.newPlaylistName")} bind:value={newName} />
    <button type="button" class="btn-primary" data-testid="playlists-create" onclick={createPlaylist}>{t("audio.create")}</button>
  {/if}
</section>

<style lang="scss">
  .audio-panel .section-title {
    margin-block: var(--gap-section) var(--gap-group);
  }
  /* The rows are spaced by the list's row gap, so the last row leaves no trailing space. */
  .audio-panel .channel-list {
    display: grid;
    row-gap: var(--gap-row);
  }
  /* The list has no trailing space, so the listen-as row below it is spaced by one row gap. */
  .audio-panel .channel-list + .listen-as {
    margin-block-start: var(--gap-row);
  }
  /* Label, slider, value readout and mute button share four columns so every slider starts at one x
   * and ends at one x. The readout column is 5ch so "100%" (three digits plus a percent sign, which
   * is wider than a digit) fits beside the mute button in every font. The label is display:
   * contents so its text and its input become the first two grid items. minmax(0, 1fr) lets the
   * slider column shrink below its intrinsic width. */
  .audio-panel .channel-row {
    display: grid;
    grid-template-columns: 7rem minmax(0, 1fr) 5ch auto;
    align-items: center;
    gap: var(--gap-group);
  }
  .audio-panel .channel-label {
    display: contents;
  }
  .audio-panel .channel-value {
    text-align: end;
    font-variant-numeric: tabular-nums;
  }
  /* The listen-as trigger shrinks and truncates inside the panel instead of sizing to its longest
   * label; min-width: 0 lets the flex item go below its content width. */
  .audio-panel .listen-as {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    min-width: 0;
  }
  .audio-panel .listen-as :global(.sc-select),
  .audio-panel .listen-as :global(select) {
    flex: 1 1 0;
    min-width: 0;
    max-width: 100%;
  }
  .audio-panel .now-playing,
  .audio-panel .recent-list,
  .audio-panel .playlists {
    list-style: none;
    padding: 0;
  }
  /* One row of mute, labelled slider and reset per sound; wraps inside a narrow panel. */
  .audio-panel .sound-controls,
  .audio-panel .gain-field {
    display: inline-flex;
    align-items: center;
    gap: var(--gap-group);
  }
  .audio-panel .sound-controls {
    flex-wrap: wrap;
  }
  @media (pointer: coarse) {
    .audio-panel .sound-controls button,
    .audio-panel .sound-controls input[type="range"],
    .audio-panel .gain-field input[type="range"],
    .audio-panel [data-testid="recent-replay"] {
      min-block-size: 44px;
    }
    .audio-panel .sound-controls button,
    .audio-panel [data-testid="recent-replay"] {
      min-inline-size: 44px;
    }
  }
  .audio-panel .playing-pos {
    margin-inline-start: var(--gap-group);
    font-variant-numeric: tabular-nums;
  }
</style>
