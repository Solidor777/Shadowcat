<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getAppContext } from "./appContext";
  import SegmentList from "./SegmentList.svelte";
  import type { ChatSegment, UnknownSegment, DocLinkTarget, WireActorOwnerRef } from "@shadowcat/core";
  import { isKnownSegment } from "@shadowcat/core";
  import { isEmojiOnly, isEmojiOnlyHtml } from "./emojiOnly";
  import RollTooltip from "./RollTooltip.svelte";

  /** A clickable "reroll this formula" segment, narrowed from `ChatSegment`. */
  type RollButtonSegment = Extract<ChatSegment, { /** Discriminant. */ kind: "roll_button" }>;

  let {
    segments,
    channel,
  }: {
    /** The message's raw segment list (including any forward-compat unknown entries). */
    segments: (ChatSegment | UnknownSegment)[];
    /** The carrying message's channel — a `roll_button` click sends its fresh `/roll` here. */
    channel: string;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;
  // `ctx.documents` is a plain store, not a rune. Reading `subscribeDocuments()` before a lookup
  // makes the enclosing template expression re-run whenever the store emits, so a `doc_link`'s
  // openability and its live-resolved text follow renames and late-arriving documents.
  const subscribeDocuments = createSubscriber((update) => ctx.documents.subscribe(update));

  /** Resolves a `doc_link` segment's target to an openable `SheetRef` when the referenced
   * document/token is present in the per-recipient OPTIMISTIC store: presence implies READ
   * (server-side redaction withholds an unauthorized doc from `base` entirely), and absence
   * renders inert plain text.
   * @param target The `doc_link` segment's target.
   * @returns The resolved open-ref, or `null` if the target isn't present in the store.
   * @example
   * ```
   * // internal; call sites use the derived per-segment resolution in the template
   * declare const target: DocLinkTarget;
   * docLinkOpenRef(target);
   * ```
   */
  function docLinkOpenRef(
    target: DocLinkTarget,
  ):
    | {
        /** The resolved top-level document's id. */
        docId: string;
        /** A one-level embedded-child pointer, if any. */
        embeddedPath?: string;
      }
    | {
        /** The resolved placed token's document id. */
        tokenId: string;
      }
    | null {
    subscribeDocuments();
    if (target.kind === "doc") {
      return ctx.documents.get(target.doc_id)
        ? { docId: target.doc_id, embeddedPath: target.embedded_path ?? undefined }
        : null;
    }
    return ctx.documents.get(target.token_id) ? { tokenId: target.token_id } : null;
  }

  /** The display text of a `doc_link`. An explicit authored `label` always wins and is never
   * re-resolved. Without one, the target's CURRENT name is read from the per-recipient optimistic
   * store, the same presence check `docLinkOpenRef` uses (a target this recipient cannot READ is
   * absent from the store, and a redacted name is `null`), so a rename updates every message that
   * links to it. A target that is absent, or whose name is withheld or empty, shows a placeholder.
   * @param target The `doc_link` segment's target.
   * @param label The segment's authored label, if any.
   * @returns The text the link renders.
   * @example
   * ```
   * declare const target: DocLinkTarget;
   * docLinkText(target, "The Villain"); // "The Villain"
   * docLinkText(target, null); // the target's current name, or a placeholder
   * ```
   */
  function docLinkText(target: DocLinkTarget, label: string | null | undefined): string {
    if (label) return label;
    subscribeDocuments();
    const id = target.kind === "doc" ? target.doc_id : target.token_id;
    const name = ctx.documents.get(id)?.name;
    if (name) return name;
    return t(target.kind === "doc" ? "chat.docLink.unknownDocument" : "chat.docLink.unknownToken");
  }

  /** Host caption for a `link_preview` card. Never throws on a malformed `url` — a preview is
   * server-fetched and validated at ingest, but the client mirror trusts nothing about the
   * stored string's shape, so a bad URL degrades to showing the raw string instead of crashing
   * the card.
   * @param url The stored preview URL.
   * @returns The URL's host, or the raw `url` string when it fails to parse.
   * @example
   * ```
   * hostOf("https://example.test/x"); // "example.test"
   * hostOf("not a url"); // "not a url"
   * ```
   */
  function hostOf(url: string): string {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  }

  /** The clickable href for a `link_preview`/`oembed` card, or `undefined` to render it
   * non-clickable. The server only ever stores an `http`/`https` URL for these segments; this
   * function does not trust that invariant across the wire boundary and independently
   * re-checks the scheme — a stored `javascript:`/`data:` URL must never become a live anchor.
   * @param url The stored URL.
   * @returns `url` when its scheme is `http:`/`https:`, else `undefined`.
   * @example
   * ```
   * safeHref("https://example.test/x"); // "https://example.test/x"
   * safeHref("javascript:alert(1)"); // undefined
   * ```
   */
  function safeHref(url: string): string | undefined {
    try {
      const scheme = new URL(url).protocol;
      return scheme === "http:" || scheme === "https:" ? url : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether a `doc_link` segment's target names a `table` document present in the
   * per-recipient optimistic store — gates the Draw affordance the same fail-closed
   * presence check `docLinkOpenRef` uses (a table this recipient cannot READ is
   * absent from the store, so no Draw button ever appears for it).
   * @param target The `doc_link` segment's target.
   * @returns `true` iff `target` is a `doc` reference whose document is present and
   * has `doc_type === "table"`.
   * @example
   * ```
   * declare const target: DocLinkTarget;
   * docLinkIsTable(target);
   * ```
   */
  function docLinkIsTable(target: DocLinkTarget): boolean {
    return target.kind === "doc" && ctx.documents.get(target.doc_id)?.doc_type === "table";
  }

  /** Draw button click on a table doc_link: posts a fresh, public draw on the
   * carrying message's channel. A rejection (no READ, cycle, etc.) is
   * player-presentable; surfaced the same way `sendRollButton` surfaces one.
   * @param tableId The referenced table document's id.
   * @example
   * ```
   * drawFromTable("t1");
   * ```
   */
  function drawFromTable(tableId: string): void {
    void ctx.chat.drawTable({ tableId, channel }).catch((e: unknown) => {
      ctx.notify(e instanceof Error ? e.message : String(e), "error");
    });
  }

  /** Svelte action for the html segment's container: a click on a same-page fragment link
   * (`href="#..."`) never reaches the browser's navigation. The hash router owns
   * `location.hash`, so a default fragment navigation would unmount the world session. A
   * surrounding view that owns the fragment targets (a note body) scrolls to them itself.
   * @param node The element holding the sanitized html.
   * @returns The action handle that removes the listener.
   * @example
   * ```
   * // internal; applied as `use:keepFragmentLinksOnPage` on the html container
   * declare const node: HTMLElement;
   * const handle = keepFragmentLinksOnPage(node);
   * handle.destroy();
   * ```
   */
  function keepFragmentLinksOnPage(node: HTMLElement): { /** Removes the click listener. */ destroy: () => void } {
    const onClick = (event: MouseEvent): void => {
      const href = (event.target as Element).closest("a")?.getAttribute("href");
      if (href?.startsWith("#")) event.preventDefault();
    };
    node.addEventListener("click", onClick);
    return { destroy: () => node.removeEventListener("click", onClick) };
  }

  /** Whether the whole body is one text or html segment whose visible text is only one to three
   * emoji, so it draws larger. The html form is what a world with Markdown or HTML on stores. */
  const emojiOnlyBody = $derived.by((): boolean => {
    const known = segments.filter(isKnownSegment);
    if (known.length !== 1) return false;
    const only = known[0];
    if (only.kind === "text") return isEmojiOnly(only.text);
    return only.kind === "html" && isEmojiOnlyHtml(only.sanitized_html);
  });

  /** Roll-button click: a fresh, public, sender-attributed `/roll` on the carrying message's
   * channel — never re-executes the carrying message's own roll. A statted button is
   * per-clicker: the send carries the clicker's own actor binding (the pending one-shot
   * `speakAsToken` first, else the sticky session `speakAs`), so the server resolves a statted
   * template's references against the clicker's own actor, never the button author's stats.
   * @param s The clicked `roll_button` segment.
   * @example
   * ```
   * sendRollButton({ kind: "roll_button", formula: "1d20", label: null, flavor: "Attack" });
   * ```
   */
  function sendRollButton(s: RollButtonSegment): void {
    const pendingToken = ctx.speakAsToken.consume();
    const actorOwner: WireActorOwnerRef | undefined = pendingToken
      ? { kind: "token_instance", token_id: pendingToken }
      : ctx.speakAs.actorId
        ? { kind: "actor", actor_id: ctx.speakAs.actorId }
        : undefined;
    // The same precedence the composer applies (pending one-shot beats the sticky selection);
    // a server refusal (e.g. an unresolvable reference) is player-presentable, so surface it.
    // A flavored button re-sends its flavor through the same `|` convention a typed
    // `/roll <formula> | <flavor>` uses.
    const content = s.flavor ? `/roll ${s.formula} | ${s.flavor}` : `/roll ${s.formula}`;
    void Promise.resolve(
      ctx.chat.send(actorOwner ? { channel, content, actorOwner } : { channel, content }),
    ).catch((e: unknown) => {
      ctx.notify(e instanceof Error ? e.message : String(e), "error");
    });
  }
</script>

{#each segments.filter(isKnownSegment) as s, i (i)}
  {#if s.kind === "text"}
    <span class="seg-text" class:emoji-only={emojiOnlyBody}>{s.text}</span>
  {:else if s.kind === "html"}
    <!-- INVARIANT: sanitized_html is ammonia-cleaned by the server's chat::sanitize —
    the ONLY chat string this app may ever pass to {@html} (`Icon` inserts bundled SVG files, never chat content). Every other segment kind
    (text, roll_embed, roll_button, link_preview, oembed, doc_link, image) renders via escaped
    interpolation only. link_preview/oembed thumbnails and image segments DO render an <img>,
    but its `src` is ALWAYS `ctx.assets.url(uuid, ...)` — this server's OWN /api/assets/{uuid}
    endpoint — never a raw external URL: the external fetch already happened server-side and
    the raw source URL is structurally never stored on any of those segments (only a Uuid asset
    id is), so there is no code path by which the viewer's browser could fetch a remote,
    attacker-chosen resource through this component. -->
    <span class="seg-html" class:emoji-only={emojiOnlyBody} use:keepFragmentLinksOnPage>{@html s.sanitized_html}</span>
  {:else if s.kind === "roll_embed"}
    <!-- `flavor` is author-written plain text: an escaped text node, never {@html}. -->
    {#if s.flavor}<span class="roll-flavor" data-testid="roll-flavor">{s.flavor}</span>{/if}
    {#if s.outcome}
      <RollTooltip outcome={s.outcome} recalcHistory={s.recalc_history} />
    {:else}
      <!-- A blind roll the server withheld from this reader: no formula, no digits. -->
      <span class="blind-roll" data-testid="blind-roll-card">{t("chat.blind.rolled")}</span>
    {/if}
  {:else if s.kind === "roll_button"}
    <button type="button" class="roll-btn" onclick={() => sendRollButton(s)}>
      {s.label ?? s.formula}
    </button>
    {#if s.flavor}<span class="roll-flavor" data-testid="roll-flavor">{s.flavor}</span>{/if}
  {:else if s.kind === "link_preview"}
    <!-- Server-fetched preview (SSRF-guarded). The client NEVER fetches
    `s.url` or any remote resource itself — title/description/url render as escaped
    text. `image_asset_id`, when present, is a server-resolved thumbnail
    served through this server's OWN /api/assets/{uuid} endpoint (see the `html`
    branch's INVARIANT comment above); the raw external image URL is never stored
    and never reaches the client. -->
    <a class="link-preview" href={safeHref(s.url)} target="_blank" rel="noopener noreferrer nofollow">
      {#if s.image_asset_id}
        <img class="link-preview-thumb" src={ctx.assets.url(s.image_asset_id)} alt="" loading="lazy" />
      {/if}
      <span class="link-preview-title">{s.title}</span>
      <span class="link-preview-description">{s.description}</span>
      <span class="link-preview-host">{hostOf(s.url)}</span>
    </a>
  {:else if s.kind === "oembed"}
    <!-- Provider-native embed from an allowlisted host (see chat::oembed's module
    doc — no autodiscovery). STRUCTURED FIELDS ONLY: the provider's own `html` never
    reaches this client. The thumbnail, when present, is served the same way a
    link_preview's thumbnail is — through this server's OWN /api/assets/{uuid}
    endpoint, never hotlinked to the provider. -->
    <a class="oembed-card" href={safeHref(s.url)} target="_blank" rel="noopener noreferrer nofollow">
      {#if s.thumbnail_asset_id}
        <img class="oembed-thumb" src={ctx.assets.url(s.thumbnail_asset_id)} alt="" loading="lazy" />
      {/if}
      <span class="oembed-provider">{s.provider_name}</span>
      {#if s.title}<span class="oembed-title">{s.title}</span>{/if}
      {#if s.author_name}<span class="oembed-author">{s.author_name}</span>{/if}
      <span class="oembed-open">{t("chat.oembedOpenOn", { provider: s.provider_name })}</span>
    </a>
  {:else if s.kind === "doc_link"}
    {@const ref = docLinkOpenRef(s.target)}
    {@const text = docLinkText(s.target, s.label)}
    {#if ref}
      <button type="button" class="doc-link btn-ghost" onclick={() => ctx.openDocument(ref)}>{text}</button>
    {:else}
      <span class="seg-text">{text}</span>
    {/if}
    {#if docLinkIsTable(s.target)}
      {@const tableId = s.target.kind === "doc" ? s.target.doc_id : ""}
      <button type="button" class="table-draw-button" data-testid="table-draw-button" onclick={() => drawFromTable(tableId)}>
        {t("chat.table.draw")}
      </button>
    {/if}
  {:else if s.kind === "image"}
    <!-- Server-resolved asset: the `[[asset:...]]` span an author placed, or a
    Markdown/HTML image URL the server fetched and asset-ified. `src` is ALWAYS
    `ctx.assets.url(asset_id, ...)` — never a raw external URL (see the `html`
    branch's INVARIANT comment above). -->
    <a class="image-segment-link" href={ctx.assets.url(s.asset_id)} target="_blank" rel="noopener noreferrer">
      <img class="image-segment" data-testid="image-segment" src={ctx.assets.url(s.asset_id, "preview")} alt={s.alt} loading="lazy" />
    </a>
  {:else if s.kind === "table_draw"}
    <!-- One executed table draw. `spec`/`raw` are GM-only server-side (see
    `roll_property_overrides`) — this component never reads them, same as
    `roll_embed`'s own GM-only fields staying opaque to RollTooltip beyond
    the recalc menu. Recursive: `row.content` renders through this SAME
    component, self-imported at the top of this file (the Svelte-5-idiomatic
    way to self-reference a component, in place of `<svelte:self>`), and
    each `row.nested` entry is itself a full `table_draw` segment, wrapped
    as a one-element segment list so the identical recursive branch renders
    it, indented. -->
    <div class="table-draw">
      <div class="table-draw-header">
        <span class="table-draw-title">{s.table_name || t("chat.table.title")}</span>
        {#if s.outcome}
          <span class="chip table-draw-roll">{s.formula}: <RollTooltip outcome={s.outcome} recalcHistory={null} /></span>
        {:else}
          <span class="blind-roll" data-testid="blind-roll-card">{t("chat.blind.rolled")}</span>
        {/if}
      </div>
      {#if !s.outcome}
        <!-- A withheld blind draw has no row either; absence of `row` here does not mean no row matched. -->
      {:else if s.row}
        <div class="table-draw-row-label">{s.row.label}</div>
        <SegmentList segments={s.row.content} {channel} />
        {#if s.row.nested.length > 0}
          <div class="table-draw-nested" aria-label={t("chat.table.nested")}>
            {#each s.row.nested as nested, j (j)}
              <SegmentList segments={[nested]} {channel} />
            {/each}
          </div>
        {/if}
      {:else}
        <div class="table-draw-no-row">{t("chat.table.noRow")}</div>
      {/if}
    </div>
  {:else if s.kind === "secret"}
    <!-- Server-redacted block. A copy whose recipient the server excluded arrives with no
    content; it renders nothing, so a stripped secret leaves no placeholder. Content that did
    arrive renders through this SAME component, inside a labelled frame. -->
    {#if s.content.length > 0}
      <span class="secret" data-testid="secret-segment">
        <span class="secret-label">{t("chat.secret.label")}</span>
        <SegmentList segments={s.content} {channel} />
      </span>
    {/if}
  {/if}
{/each}

<style lang="scss">
  .seg-text {
    // Preserves author-typed newlines in a plain-text segment; without this a multi-line
    // message collapses to one visual line despite the \n surviving in the DOM text node.
    white-space: pre-wrap;
  }
  .emoji-only {
    // A body of only one to three emoji draws at figure size; emoji inside text keep text size.
    font-size: var(--font-size-figure);
    line-height: 1.2;
  }
  .secret {
    // Frames a block only some readers receive, so it reads apart from public text.
    display: inline-block;
    border: 1px dashed currentColor;
    border-radius: var(--radius-1, 4px);
    padding: 0 var(--space-1);
  }
  .secret-label {
    // Small caps-style badge naming the block as restricted.
    font-size: var(--font-size-label);
    text-transform: uppercase;
    opacity: 0.7;
    margin-inline-end: var(--space-1);
  }
  .roll-flavor {
    // Caption beside the roll; plain escaped text, dimmed so the roll result stays primary.
    opacity: 0.75;
    font-style: italic;
    margin-inline: var(--space-1);
  }
  .blind-roll {
    // Compact card for a blind roll withheld from this reader; italic and dimmed like a
    // placeholder, since it carries no result.
    display: inline-block;
    padding: 0 var(--space-1);
    border: 1px dashed currentColor;
    border-radius: var(--radius-1, 4px);
    font-style: italic;
    opacity: 0.8;
  }
  .roll-btn {
    // Touch floor: matches the message card's `.actions` control sizing.
    min-height: 44px;
    min-width: 44px;
    padding: 0 var(--space-1);
  }
  // Images size to the card and sit on their own line, forced to a new line rather than
  // flowing inline with surrounding text. `max-width` caps the width; `display: block` forces
  // the break an inline <img> would not take.
  .seg-html :global(img) {
    max-width: 100%;
    display: block;
  }
  // Link-preview card: server-fetched title/description/host, all escaped text; an <img>
  // renders only when image_asset_id is present, its src always ctx.assets.url(uuid) — never
  // a raw external URL. The whole card is the link (44px touch floor on the anchor itself).
  .link-preview {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    min-height: 44px;
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    text-decoration: none;
    color: inherit;
  }
  .link-preview-title {
    font-weight: var(--font-weight-bold);
  }
  .link-preview-description {
    opacity: 0.75;
    // Clamps to ~2 lines rather than letting a long server-fetched description balloon the
    // card's height in the message list.
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .link-preview-host {
    font-size: var(--font-size-label);
    opacity: 0.6;
  }
  .link-preview-thumb,
  .oembed-thumb {
    display: block;
    max-width: 100%;
    max-height: 160px;
    object-fit: cover;
    border-radius: var(--radius-1, 4px);
  }
  .oembed-card {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1, 4px);
    text-decoration: none;
    color: inherit;
  }
  .oembed-provider {
    font-size: var(--font-size-label);
    opacity: 0.7;
    text-transform: uppercase;
  }
  .oembed-open {
    font-size: var(--font-size-label);
    opacity: 0.6;
  }
  .doc-link {
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
    text-decoration: underline;
  }
  .doc-link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  // Image segment: sized like the html-sink's <img> and the preview thumbnails above, but
  // wrapped in its own anchor to the full-resolution asset (`ctx.assets.url(id)`, no variant)
  // rather than a link-preview's external click-through — clicking a chat image opens the
  // original, not a third-party page. 44px touch floor via min-height on the anchor, matching
  // `.link-preview`'s own floor.
  .image-segment-link {
    display: inline-block;
    min-height: 44px;
  }
  .image-segment {
    max-width: 100%;
    display: block;
    border-radius: var(--radius-1, 4px);
  }
  .table-draw-button {
    border-radius: var(--radius-1, 4px);
    padding: 0 var(--space-1);
    min-height: 44px;
    cursor: pointer;
    font: inherit;
  }
  .table-draw {
    display: block;
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1, 4px);
  }
  .table-draw-header {
    // Title left, roll chip right; the chip wraps under the title on a narrow card.
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-1);
  }
  .table-draw-title {
    // The title labels the card; the drawn result below is the main line, so the title is smaller
    // and lighter than it.
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-label);
  }
  .table-draw-roll {
    font-size: var(--font-size-label);
    padding: 0 var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
  }
  .table-draw-row-label {
    // The drawn result is the main line of the card: larger and heavier than the title.
    font-size: var(--font-size-title);
    font-weight: var(--font-weight-bold);
  }
  .table-draw-no-row {
    font-style: italic;
    opacity: 0.7;
  }
  .table-draw-nested {
    margin-top: var(--gap-group);
    padding-left: var(--space-2, 1rem);
    border-left: 2px solid var(--border);
  }
</style>
