<script lang="ts">
  import type { Component } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import {
    getAppContext,
    backupMenuItems,
    SegmentList,
    confirmDialog,
    ContextMenu,
    RowMenuButton,
    Icon,
    ICONS,
    createContextMenuTrigger,
    type ContextMenuItem,
    type ContextMenuRequest,
    Select,
    TextBox,
    escapeSave,
  } from "@shadowcat/ui-kit";
  import {
    CHAT_CARD_EXTENSION_CONTRACT,
    parseMessageEngine,
    isKnownSegment,
    resolveTokenActor,
    actorDisplayName,
    baseRollDice,
    numericBounds,
    type ChatSegment,
    type RollEmbedSegment,
    type RollOutcome,
    type UnknownSegment,
    type WireActorOwnerRef,
    type WireDocument,
  } from "@shadowcat/core";

  let {
    message,
    showChannel,
  }: {
    /** The stored message document; its `engine` body is parsed below via `parseMessageEngine`. */
    message: WireDocument;
    /** Whether to render the `channel` chip — true only in the "All" view, where channel is otherwise ambiguous. */
    showChannel: boolean;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  // Fail-closed body parse: `parseMessageEngine` returns null on a wrong
  // doc_type or ANY schema-mismatched `engine` body, so a malformed/
  // foreign-shaped body renders nothing rather than a partially-broken card.
  const sys = $derived(parseMessageEngine(message));

  // Bridges the framework-neutral registry's subscribe/snapshot to Svelte's reactivity, the
  // same pattern `Settings.svelte` uses for its contributed sections.
  const subscribeExtensions = createSubscriber((update) => {
    const off = ctx.contributions.subscribe(update);
    return () => off();
  });

  // Extensions render in descending `priority`; equal priorities fall back to the registering
  // module id, then the contribution id — the `pickSheetContribution` tie-break, so the order does not
  // depend on module load order. A provider whose `match` returns false for this message's
  // `system` is skipped; a provider without `match` renders for every message.
  const extensions = $derived.by(() => {
    subscribeExtensions();
    if (!sys) return [];
    const engine = sys;
    return ctx.contributions
      .entriesFor(CHAT_CARD_EXTENSION_CONTRACT)
      .filter((e) => e.contribution.chatCardExtension && (!e.contribution.chatCardExtension.match || e.contribution.chatCardExtension.match(message.system, engine)))
      .sort((a, b) => {
        const pa = a.contribution.chatCardExtension!.priority;
        const pb = b.contribution.chatCardExtension!.priority;
        if (pb !== pa) return pb > pa ? 1 : -1;
        return (a.module ?? a.contribution.id).localeCompare(b.module ?? b.contribution.id) || a.contribution.id.localeCompare(b.contribution.id);
      })
      .map((e) => e.contribution);
  });

  // The author's account colour accent, from the same roster read as `ctx.members`.
  const authorColour = $derived(sys ? (ctx.memberProfiles.get(sys.user_owner)?.colour ?? null) : null);
  const authorName = $derived(sys ? (ctx.members.get(sys.user_owner) ?? sys.user_owner.slice(0, 8)) : "");

  // Actor attribution: wraps the ActorOwnerRef in the same read-through every other
  // actor/token consumer uses (resolveTokenActor + actorDisplayName), so the OwnerOrGm
  // name-redaction and dangling-reference fail-closed behavior are inherited, not
  // reimplemented here — true for BOTH branches: `actor_owner.kind === "actor"` has no token
  // to read, so a synthetic link-mode wrapper stands in for one (its `overrides: {}` is a
  // verified no-op — `resolveTokenActor`/`project` read only
  // `engine.actor_id`/`engine.overrides` off the wrapper, and every
  // `overrides?.X` on an empty object falls through to the real actor's own field); a
  // `token_instance` ref resolves the real placed token through the identical function,
  // unmodified.
  const actorName = $derived.by((): string | null => {
    const owner = sys?.actor_owner;
    if (!owner) return null;
    return resolveActorOwnerName(owner);
  });

  // The actor name becomes an openDocument link when the referenced document is present in
  // the per-recipient OPTIMISTIC store (`ctx.documents` is the `OptimisticClient` view —
  // base confirmed by the server, plus this client's own pending intents): normally presence
  // implies READ, since server-side redaction withholds
  // an unauthorized doc from `base` entirely, EXCEPT a doc present only via this client's own
  // not-yet-confirmed `applyIntent` prediction (e.g. an actor this user just tried to create)
  // hasn't cleared that check yet — the link briefly reflects the local guess until the
  // confirm/reject echo settles. A `token_instance` ref opens the token (its embedded actor);
  // an `actor` ref opens the actor doc. Absent ⇒ plain text, no link.
  const actorOpenRef = $derived.by((): {
    /** A live placed-token id to open (`token_instance` owner ref). */
    tokenId: string;
  } | {
    /** A live actor-document id to open (`actor` owner ref). */
    docId: string;
  } | null => {
    const owner = sys?.actor_owner;
    if (!owner) return null;
    if (owner.kind === "actor") return ctx.documents.get(owner.actor_id) ? { docId: owner.actor_id } : null;
    return ctx.documents.get(owner.token_id) ? { tokenId: owner.token_id } : null;
  });

  /** Resolves an `ActorOwnerRef` to its display name via the shared
   * `resolveTokenActor`/`actorDisplayName` read-through (see `actorName` above for why both
   * branches inherit the same redaction/fail-closed behavior).
   * @param owner The message's `actor_owner` reference.
   * @returns The resolved display name, or `null` for a dangling/unresolvable reference.
   * @example
   * ```
   * // internal; call sites use the `actorName` derived above
   * resolveActorOwnerName({ kind: "actor", actor_id: "00000000-0000-0000-0000-000000000001" });
   * ```
   */
  function resolveActorOwnerName(owner: WireActorOwnerRef): string | null {
    if (owner.kind === "actor") {
      const synthetic = { engine: { actor_id: owner.actor_id, overrides: {} } } as unknown as WireDocument;
      const eff = resolveTokenActor(synthetic, ctx.documents);
      return eff ? actorDisplayName(eff) : null;
    }
    const token = ctx.documents.get(owner.token_id);
    if (!token) return null;
    const eff = resolveTokenActor(token, ctx.documents);
    return eff ? actorDisplayName(eff) : null;
  }

  /** `HH:MM` in the VIEWER's local timezone (`Date.getHours`/`getMinutes` read local time,
   * not UTC) — a reader comparing this against a server-side UTC timestamp elsewhere must
   * account for the offset. `timeTitle` below renders the same instant via `toLocaleString`,
   * which also defaults to local time, so the two never disagree on timezone, only on format
   * verbosity.
   * @param ms The message's `created_at` epoch milliseconds.
   * @returns A zero-padded `HH:MM` string.
   * @example
   * ```
   * formatTime(0); // "00:00" in UTC; the viewer's local offset shifts this
   * ```
   */
  function formatTime(ms: number): string {
    const d = new Date(ms);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  const timeLabel = $derived(formatTime(message.created_at));
  const timeTitle = $derived(new Date(message.created_at).toLocaleString());

  const whisperNames = $derived.by((): string => {
    if (sys?.audience.kind !== "whisper") return "";
    return sys.audience.recipients.map((r: string) => ctx.members.get(r) ?? r.slice(0, 8)).join(", ");
  });

  /** Concatenates `text` segments only — the edit-prefill + roll-shell source of truth.
   * @param content The message's segment list (raw, including any unknown segments).
   * @returns The concatenated text of every known `text` segment, in order.
   * @example
   * ```
   * textOf([{ kind: "text", text: "hi" }]); // "hi"
   * ```
   */
  function textOf(content: (ChatSegment | UnknownSegment)[]): string {
    return content.filter(isKnownSegment).filter((s) => s.kind === "text").map((s) => (s as Extract<ChatSegment, { /** Discriminant, already matched by the preceding filter. */ kind: "text" }>).text).join("");
  }

  // The two explicit roll-command prefixes `chat::parse_command` accepts via its
  // `for tok in ["/roll ", "/r "]` loop — exact, case-sensitive match, same
  // trailing space on each. The server ALSO accepts a bare `/NdM` shorthand
  // as a separate roll-triggering form (also inside `parse_command`, matched via
  // `strip_prefix('/')` + `is_dice_shorthand`, not this loop) — omitted here on purpose, so a
  // bare `/NdM` matches neither entry and `rollFormula` below displays it verbatim (leading
  // slash included) rather than stripping a prefix. This is a display-scope statement about
  // THIS client's formula rendering, not a claim that the server ignores `/NdM` — it does not.
  const ROLL_COMMAND_PREFIXES = ["/roll ", "/r "];

  /** Roll-pending display formula. `source` holds the FULL raw author input (including any
   * command token) so a markdown/html-enabled world's `sanitize()` wrapping the body into a
   * single `Segment::Html` never loses the formula — `textOf` alone would read empty here. */
  const rollFormula = $derived.by((): string => {
    if (!sys) return "";
    const src = sys.source ?? textOf(sys.content);
    for (const prefix of ROLL_COMMAND_PREFIXES) {
      if (src.startsWith(prefix)) return src.slice(prefix.length);
    }
    return src;
  });

  // Block form only when the WHOLE RAW content is exactly one segment and that segment is a
  // roll_embed (server invariant: a successful roll's content is built as exactly one
  // RollEmbed — `handle_send_message` constructs it, pinned by the test
  // `roll_message_never_gets_a_link_preview_even_when_previews_enabled`).
  // The length check runs against `sys.content` (raw, pre-filter) rather than the
  // known-segment-filtered list — filtering first would let an extra UNKNOWN segment silently
  // vanish and the lone roll_embed still render as a block, contradicting this guard's own
  // "additional/other segments fall back to the pending shell" intent.
  // A roll_embed the server withheld (no outcome) is not a block: `isWithheldRoll` below renders it.
  const rollBlock = $derived.by((): (RollEmbedSegment & { /** The formula, present on a block. */ formula: string; /** The outcome, present on a block. */ outcome: RollOutcome }) | null => {
    if (!sys || sys.kind !== "roll") return null;
    if (sys.content.length !== 1) return null;
    const known = sys.content.filter(isKnownSegment);
    if (known.length === 1 && known[0].kind === "roll_embed" && known[0].formula !== undefined && known[0].outcome !== undefined) {
      return known[0] as RollEmbedSegment & { /** The formula, present on a block. */ formula: string; /** The outcome, present on a block. */ outcome: RollOutcome };
    }
    return null;
  });

  // A blind roll's card for a reader the server withheld the result from: every raw segment a
  // known `roll_embed` or `table_draw` with no outcome. The audience gate keeps a malformed
  // public roll on the pending-shell fallback; `SegmentList` draws the "rolled blind" card.
  const isWithheldRoll = $derived.by((): boolean => {
    if (!sys || sys.kind !== "roll" || sys.audience.kind !== "blind" || sys.content.length === 0) return false;
    return sys.content.every((s) => isKnownSegment(s) && (s.kind === "roll_embed" || s.kind === "table_draw") && s.outcome === undefined);
  });

  // A `table_draw` message is ALSO `MessageKind::Roll` (`tables::handle_draw_table` reuses
  // chat's own authoring chokepoint), but its content is one-or-more `Segment::TableDraw`
  // entries, never a lone `roll_embed` — `rollBlock` above
  // never matches it. Recognized narrowly (every raw segment a KNOWN `table_draw`) so it never
  // absorbs the genuinely-unrenderable shapes (plain text/html, an unknown segment, a roll_embed
  // plus an extra segment) the pending-shell fallback below still exists to catch.
  const isTableDrawContent = $derived.by((): boolean => {
    if (!sys || sys.kind !== "roll" || sys.content.length === 0) return false;
    return sys.content.every((s) => isKnownSegment(s) && s.kind === "table_draw");
  });

  // Advisory only — the server independently re-authorizes every edit/delete against its own
  // owner-or-GM check (in `handle_edit_message` for edit, `handle_delete_message` for
  // delete); this gate only decides whether to SHOW the actions, never whether one succeeds.
  const canModerate = $derived(!!sys && (sys.user_owner === ctx.selfId || ctx.role === "gm"));

  const isGm = $derived(ctx.role === "gm");  // Per-die "replace with" draft input, keyed by die id -- a plain object
  // (not a Map) so Svelte's reactivity tracks individual key writes.
  let replaceDrafts = $state<Record<number, string>>({});

  /** Sends a single-op recalc for the given die.
   * @param rollId The targeted roll's stable id.
   * @param op The single targeted mutation.
   * @example
   * ```
   * // internal; called from the recalc menu's action buttons
   * sendRecalc("roll-1", { kind: "reroll_dice", ids: [0] });
   * ```
   */
  function sendRecalc(
    rollId: string,
    op:
      | {
          /** Discriminant. */
          kind: "reroll_dice";
          /** The base die ids to reroll in place. */
          ids: number[];
        }
      | {
          /** Discriminant. */
          kind: "replace_die";
          /** The base die id whose natural is overwritten. */
          id: number;
          /** The GM-entered replacement natural. */
          natural: number;
        }
      | {
          /** Discriminant. */
          kind: "remove_dice";
          /** The base die ids to drop from the roll. */
          ids: number[];
        },
  ): void {
    ctx.chat.recalc(message.id, rollId, [op]);
  }

  // GM reveal/conceal editor state. Advisory UI only: the server re-authorizes every
  // revision against its own GM-only check in `handle_revise_audience`.
  let revising = $state(false);
  let reviseKind = $state<"public" | "gm_only" | "whisper" | "blind">("public");
  let reviseRecipients = $state<string[]>([]);
  // Members a whisper can name: everyone but the author, who always keeps the message.
  const whisperCandidates = $derived(
    [...ctx.members.entries()].filter(([id]) => id !== sys?.user_owner).sort((a, b) => a[1].localeCompare(b[1])),
  );

  /** Opens the audience editor seeded from the message's current audience.
   * @example
   * ```
   * // internal; called from the "Change audience" button
   * startRevise();
   * ```
   */
  function startRevise(): void {
    if (!sys) return;
    reviseKind = sys.audience.kind;
    reviseRecipients = sys.audience.kind === "whisper" ? [...sys.audience.recipients] : [];
    revising = true;
  }
  /** Sends the chosen audience via `ctx.chat.reviseAudience` and closes the editor; a server
   * rejection surfaces through chat's shared `ChatError` seam, not through this function.
   * @example
   * ```
   * // internal; called from the audience editor's Apply button
   * applyRevise();
   * ```
   */
  function applyRevise(): void {
    const audience = reviseKind === "whisper" ? { kind: "whisper" as const, recipients: [...reviseRecipients] } : { kind: reviseKind };
    ctx.chat.reviseAudience(message.id, audience);
    revising = false;
  }

  let editing = $state(false);
  let draft = $state("");
  /** The draft as the edit began. */
  let editFrom = "";
  // A deleted message and a message being edited offer no actions: the tombstone has nothing
  // to act on, and the edit box has its own Save and Cancel.
  const actionsAllowed = $derived(!!sys && canModerate && !sys.deleted_at && !editing);

  /** Enters edit mode, prefilling the draft from the raw author input (falling back to the
   * rendered text when `source` is absent).
   * @example
   * ```
   * // internal; called from the edit action button
   * startEdit();
   * ```
   */
  function startEdit(): void {
    if (!sys) return;
    editFrom = sys.source ?? textOf(sys.content);
    draft = editFrom;
    editing = true;
  }
  /** Submits the edit draft via `ctx.chat.edit` and exits edit mode optimistically; a server
   * rejection surfaces separately through chat's shared `ChatError` seam, not through this
   * function.
   * @example
   * ```
   * // internal; called from the edit box's Save button
   * saveEdit();
   * ```
   */
  function saveEdit(): void {
    ctx.chat.edit(message.id, draft);
    editing = false;
  }
  /** Discards the draft and exits edit mode without sending anything.
   * @example
   * ```
   * // internal; called from the edit box's Cancel button
   * cancelEdit();
   * ```
   */
  function cancelEdit(): void {
    editing = false;
  }
  /** Ends the edit as Escape does: a changed, non-empty draft is saved; anything else only closes
   * the edit box, so an untouched message is never marked edited.
   * @example
   * ```
   * // private function; the edit box's Escape save
   * saveOrDiscardEdit();
   * ```
   */
  function saveOrDiscardEdit(): void {
    if (draft.trim() && draft !== editFrom) saveEdit();
    else cancelEdit();
  }
  /** Sends chat's dedicated delete frame (`ctx.chat.delete`) after a confirm dialog.
   * The server applies this as a soft-tombstoning `Operation::Update` on `/engine` in
   * `handle_delete_message`, published under `WriteOrigin::ServerMessageRevision` — never a
   * hard `Operation::Delete`; the doc stays in the sequenced log at its original seq. A
   * client-authored hard delete of a `message` doc is independently rejected at both
   * transport ingress points (`ops_target_message`), so this frame is the only
   * client-reachable way a STORED message doc's content is ever removed — it does not cover a
   * world delete, which removes message docs wholesale outside this path entirely.
   * @example
   * ```
   * // internal; called from the delete action button
   * doDelete();
   * ```
   */
  async function doDelete(): Promise<void> {
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "chat.deleteTitle",
        messageKey: "chat.deleteConfirm",
        confirmLabelKey: "chat.delete",
        cancelLabelKey: "chat.cancel",
        danger: true,
      },
    );
    if (confirmed) ctx.chat.delete(message.id);
  }

  /** The card element, read by `noTextSelected` to scope the selection check to this card. */
  let cardEl = $state<HTMLElement | null>(null);
  /** The open actions menu's position and items, or null when none is open. */
  let contextMenu = $state<ContextMenuRequest | null>(null);

  /** The actions the viewer may run on this message, in menu order: Edit and Delete for the
   * author or a GM; Change audience, Back up and Restore for a GM only. Advisory like `canModerate`: the server
   * re-authorizes each action.
   * @returns The allowed items; empty when none is allowed.
   * @example
   * ```
   * // internal; read by the menu button and the context-menu trigger
   * menuItems();
   * ```
   */
  function menuItems(): ContextMenuItem[] {
    if (!actionsAllowed) return [];
    const items: ContextMenuItem[] = [{ id: "edit", labelKey: "chat.edit", icon: "edit", action: startEdit }];
    if (isGm) items.push({ id: "revise", labelKey: "chat.revise.open", icon: "users", action: startRevise });
    items.push(...backupMenuItems(ctx, message));
    items.push({ id: "delete", labelKey: "chat.delete", icon: "trash", danger: true, action: doDelete });
    return items;
  }

  /** Whether no text inside this card is selected. A held touch on selected text is the
   * browser's selection gesture, so the menu must not open over it.
   * @returns `false` while a non-empty selection starts inside the card.
   * @example
   * ```
   * // internal; passed to the context-menu trigger as `canOpen`
   * noTextSelected();
   * ```
   */
  function noTextSelected(): boolean {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !cardEl) return true;
    return !cardEl.contains(selection.anchorNode);
  }

  const menuTrigger = createContextMenuTrigger({
    getItems: menuItems,
    onOpen: (request) => (contextMenu = request),
    canOpen: noTextSelected,
  });
</script>

{#if sys}
  <article bind:this={cardEl} {...menuTrigger} class="card" class:emote={sys.kind === "emote"} class:ooc={sys.kind === "ooc"} class:system={sys.kind === "system"}>
    <header class="header">
      <span class="author" style:color={authorColour ?? undefined}>{authorName}</span>
      {#if actorName}
        {#if actorOpenRef}
          <button type="button" class="actor-name link btn-ghost" onclick={() => ctx.openDocument(actorOpenRef)} aria-label={t("chat.openActor", { name: actorName })}>({actorName})</button>
        {:else}
          <em class="actor-name">({actorName})</em>
        {/if}
      {/if}
      <time datetime={new Date(message.created_at).toISOString()} title={timeTitle}>{timeLabel}</time>
      {#if showChannel}
        <span class="chip channel">{sys.channel}</span>
      {/if}
      {#if sys.edited_at}
        <span class="chip edited">{t("chat.edited")}</span>
      {/if}
      {#if sys.audience.kind === "whisper"}
        <span class="chip whisper">{t("chat.whisperTo", { names: whisperNames })}</span>
      {/if}
      {#if sys.audience.kind === "gm_only"}
        <span class="chip gm">{t("chat.gmBadge")}</span>
      {/if}
      {#if sys.audience.kind === "blind" && isGm}
        <span class="chip blind" data-testid="blind-badge">{t("chat.blind.badge")}</span>
      {/if}
      {#if sys.kind === "system"}
        <span class="chip system-badge">{t("chat.systemBadge")}</span>
      {/if}
      {#if sys.kind === "ooc"}
        <span class="chip ooc-badge">{t("chat.kind.ooc")}</span>
      {/if}
      {#if actionsAllowed}
        <span class="header-actions">
          <button type="button" class="delete-button btn-ghost" aria-label={t("chat.delete")} onclick={doDelete}><Icon svg={ICONS.trash} /></button>
          <RowMenuButton getItems={menuItems} label={t("chat.actions")} onOpen={(request) => (contextMenu = request)} />
        </span>
      {/if}
    </header>

    {#if sys.deleted_at}
      <p class="tombstone">{t("chat.deleted")}</p>
    {:else if editing}
      <div class="edit-box" use:escapeSave={saveOrDiscardEdit}>
        <TextBox aria-label={t("chat.edit")} bind:value={draft} />
        <div class="edit-actions">
          <button type="button" onclick={saveEdit}>{t("chat.save")}</button>
          <button type="button" onclick={cancelEdit}>{t("chat.cancel")}</button>
        </div>
      </div>
    {:else}
      <div class="body">
        {#if rollBlock}
          <div class="roll-block">
            <div class="roll-formula" aria-label={t("chat.roll.formula")}>{rollBlock.formula}</div>
            {#if rollBlock.outcome.successes != null}
              <div class="roll-result">
                <span class="roll-successes">{ctx.plural("chat.roll.successes", rollBlock.outcome.successes, { n: rollBlock.outcome.successes })}</span>
                {#if rollBlock.outcome.tier_label}
                  <span class="roll-tier">{rollBlock.outcome.tier_label}</span>
                {:else if rollBlock.outcome.pass != null}
                  <span class="roll-pass" class:pass={rollBlock.outcome.pass} class:fail={!rollBlock.outcome.pass}>
                    {rollBlock.outcome.pass ? t("chat.roll.pass") : t("chat.roll.fail")}
                  </span>
                {/if}
              </div>
            {:else}
              <div class="roll-result roll-total">{rollBlock.outcome.total}</div>
            {/if}
            <div class="roll-dice">
              {#each rollBlock.outcome.records as r, i (i)}
                <span
                  class="die-chip"
                  class:dropped={!r.kept}
                  class:crit-success={r.crit_success}
                  class:crit-fail={r.crit_fail}
                >
                  <span class="die-value">{r.value}</span>
                  {#if r.label}<span class="die-label">{r.label}</span>{/if}
                  {#if r.symbols.length > 0}<span class="die-symbols">{r.symbols.join(" ")}</span>{/if}
                </span>
              {/each}
              {#each rollBlock.outcome.labeled_consts as c, i (i)}
                <span class="die-chip const-chip">
                  <span class="die-value">{c.value}</span>
                  {#if c.label}<span class="die-label">{c.label}</span>{/if}
                </span>
              {/each}
            </div>
            {#if rollBlock.recalc_history?.length}
              <span class="chip recalculated">{t("chat.roll.recalculated")}</span>
            {/if}
            {#if isGm && rollBlock.raw}
              {@const rollId = rollBlock!.roll_id!}
              <details class="recalc">
                <summary>{t("chat.roll.editRoll")}</summary>
                <div class="recalc-menu">
                  {#each baseRollDice(rollBlock.raw) as die, i (die.id)}
                    {@const bounds = numericBounds(die.kind)}
                    <div class="recalc-die-row">
                      <span class="recalc-die-natural">{die.natural}</span>
                      <button type="button" onclick={() => sendRecalc(rollId, { kind: "reroll_dice", ids: [die.id] })}>
                        {t("chat.roll.reroll")}
                      </button>
                      <button type="button" onclick={() => sendRecalc(rollId, { kind: "remove_dice", ids: [die.id] })}>
                        {t("chat.roll.remove")}
                      </button>
                      {#if bounds}
                        <input
                          type="number"
                          aria-label={t("chat.roll.replaceInput", { index: i + 1 })}
                          min={bounds.min}
                          max={bounds.max}
                          value={replaceDrafts[die.id] ?? ""}
                          oninput={(e) => (replaceDrafts[die.id] = (e.currentTarget as HTMLInputElement).value)}
                        />
                        <button
                          type="button"
                          onclick={() => {
                            const n = Number(replaceDrafts[die.id]);
                            if (Number.isFinite(n)) sendRecalc(rollId, { kind: "replace_die", id: die.id, natural: n });
                          }}
                        >
                          {t("chat.roll.replace")}
                        </button>
                      {/if}
                    </div>
                  {/each}
                </div>
              </details>
            {/if}
            {#if rollBlock.outcome.positive_counter !== 0 || rollBlock.outcome.negative_counter !== 0}
              <div class="roll-counters">
                {#if rollBlock.outcome.positive_counter !== 0}
                  <span class="counter positive">+{rollBlock.outcome.positive_counter}</span>
                {/if}
                {#if rollBlock.outcome.negative_counter !== 0}
                  <span class="counter negative">-{rollBlock.outcome.negative_counter}</span>
                {/if}
              </div>
            {/if}
            {#if Object.keys(rollBlock.outcome.symbol_counts).length > 0}
              <div class="roll-symbol-counts">
                {#each Object.entries(rollBlock.outcome.symbol_counts) as [symbol, count] (symbol)}
                  <span class="symbol-count">{symbol}: {count}</span>
                {/each}
              </div>
            {/if}
          </div>
        {:else if isTableDrawContent || isWithheldRoll}
          <SegmentList segments={sys.content} channel={sys.channel} />
        {:else if sys.kind === "roll"}
          <p class="roll-pending">{t("chat.rollPending", { formula: rollFormula })}</p>
        {:else}
          <p>
            {#if sys.kind === "emote"}
              <span class="seg-text">{authorName} </span>
            {/if}
            <SegmentList segments={sys.content} channel={sys.channel} />
          </p>
        {/if}
      </div>

      {#each extensions as extension (extension.id)}
        {@const ExtensionComponent = extension.component as Component<Record<string, unknown>>}
        <div class="card-extension">
          <ExtensionComponent {...(extension.props ?? {})} system={message.system} message={sys} />
        </div>
      {/each}

      {#if isGm && revising}
        <div class="revise-box">
          <Select
            label={t("chat.revise.audience")}
            options={[{ value: "public", label: t("chat.revise.public") }, { value: "gm_only", label: t("chat.revise.gmOnly") }, { value: "blind", label: t("chat.revise.blind") }, { value: "whisper", label: t("chat.revise.whisper") }]}
            value={reviseKind}
            onchange={(picked) => (reviseKind = picked as typeof reviseKind)}
          />
          {#if reviseKind === "whisper"}
            <ul class="revise-recipients">
              {#each whisperCandidates as [id, name] (id)}
                <li>
                  <label>
                    <input type="checkbox" value={id} bind:group={reviseRecipients} />
                    {name}
                  </label>
                </li>
              {/each}
            </ul>
          {/if}
          <div class="revise-actions">
            <button type="button" onclick={applyRevise}>{t("chat.revise.apply")}</button>
            <button type="button" onclick={() => (revising = false)}>{t("chat.cancel")}</button>
          </div>
        </div>
      {/if}
    {/if}
  </article>
  {#if contextMenu}
    <ContextMenu items={contextMenu.items} x={contextMenu.x} y={contextMenu.y} onClose={() => (contextMenu = null)} />
  {/if}
{/if}

<style lang="scss">
  .card {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .header {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--gap-group);
  }
  .author {
    font-weight: var(--font-weight-bold);
  }
  .chip {
    font-size: var(--font-size-label);
    padding: 0 4px;
    border-radius: var(--radius-1);
    border: 1px solid var(--border);
  }
  .revise-box {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
  }
  .revise-recipients {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .revise-recipients label {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
    min-height: 2.5rem;
  }
  .revise-actions {
    display: flex;
    gap: var(--gap-group);
  }
  .tombstone {
    font-style: italic;
    opacity: 0.7;
  }
  .actor-name.link {
    font-style: italic;
    padding: 0;
    color: var(--accent);
    cursor: pointer;
    font: inherit;
  }
  .actor-name.link:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  // Single hook for emote styling — anchored on .card (the class:emote binding), not a
  // second class on the inner <p>, so there is one source of truth for "this is an emote".
  .card.emote .body p {
    font-style: italic;
  }
  // Out-of-character text reads italic like an emote; the header's OOC chip names the kind.
  .card.ooc .body p {
    font-style: italic;
  }
  .roll-pending {
    font-family: var(--font-mono);
  }
  .roll-block {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding: var(--space-1);
  }
  .roll-formula {
    font-family: var(--font-mono);
    opacity: 0.8;
  }
  .roll-result {
    display: flex;
    align-items: baseline;
    gap: var(--gap-group);
    font-size: var(--font-size-figure);
    font-variant-numeric: tabular-nums;
    font-weight: var(--font-weight-bold);
  }
  .roll-pass.pass {
    color: var(--success);
  }
  .roll-pass.fail {
    color: var(--danger);
  }
  .roll-dice {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  .die-chip {
    display: inline-flex;
    align-items: baseline;
    gap: 4px;
    padding: 0 var(--space-1-5);
    font-variant-numeric: tabular-nums;
  }
  .die-chip.dropped {
    opacity: 0.5;
    text-decoration: line-through;
  }
  .die-chip.crit-success {
    color: var(--success);
  }
  .die-chip.crit-fail {
    color: var(--danger);
  }
  .die-label,
  .die-symbols {
    font-size: var(--font-size-label);
    opacity: 0.8;
  }
  .roll-counters,
  .roll-symbol-counts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    font-size: var(--font-size-sm);
  }
  .counter.positive {
    color: var(--success);
  }
  .counter.negative {
    color: var(--danger);
  }
  .chip.recalculated {
    font-style: normal;
    opacity: 0.9;
  }
  .recalc > summary {
    cursor: pointer;
    color: var(--text-muted);
    min-height: 32px;
    display: flex;
    align-items: center;
    @media (pointer: coarse) {
      min-height: 44px;
    }
  }
  .recalc-menu {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
    padding-top: var(--space-1);
    border-top: 1px dashed var(--border);
  }
  .recalc-die-row {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
  .recalc-die-row input[type="number"] {
    width: 4em;
  }
  .recalc-die-row button {
    min-height: 44px;
    padding: 0 var(--space-1);
  }
  .card.system {
    font-family: var(--font-display);
    opacity: 0.75;
    font-style: italic;
  }
  .chip.system-badge {
    font-style: normal;
    opacity: 0.9;
  }
  .seg-text {
    // Preserves author-typed newlines in a plain-text segment; without this a multi-line
    // message collapses to one visual line despite the \n surviving in the DOM text node.
    white-space: pre-wrap;
  }
  // The buttons keep the touch-sized hit area but take no height in the header row: a negative
  // block margin cancels the excess over one text line, so a message is no taller than its text.
  // position: relative paints the overflow above the body, which follows the header in the DOM.
  .header-actions {
    position: relative;
    display: inline-flex;
    align-items: center;
    align-self: center;
    margin-inline-start: auto;
    margin-block: calc((1lh - var(--input-height-coarse)) / 2);
  }
  .delete-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--danger);
    cursor: pointer;
    @media (pointer: coarse) {
      min-width: var(--input-height-coarse);
      min-height: var(--input-height-coarse);
    }
  }
  .edit-box {
    display: flex;
    flex-direction: column;
    gap: var(--gap-group);
  }
  // The frame adds a 1px border on each side, so the textarea's minimum is 2px short of the 44px touch target.
  .edit-box :global(.sc-textbox textarea) {
    min-height: calc(44px - 2px);
  }
  .edit-actions {
    display: flex;
    gap: var(--gap-group);
  }
</style>
