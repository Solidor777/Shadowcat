<script lang="ts">
  import type { WorldEntry } from "@shadowcat/types";
  import { listWorlds, createWorld, acceptInvite, deleteWorld } from "../entryApi";
  import { t, ContextMenu, RowMenuButton, escapeCoordinator, ESCAPE_PRIORITY, type ContextMenuRequest } from "@shadowcat/ui-kit";

  let {
    onEnter,
  }: {
    /** Invoked to enter a world, whether picked from the list, just created, or just
     * redeemed via invite — `Entry` hands this straight through to the shell. */
    onEnter: (worldId: string) => void;
  } = $props();
  let worlds = $state<WorldEntry[]>([]);
  /** True once the first world-list request settled; until then the form order is not decided, so it does not flip on arrival. */
  let loaded = $state(false);
  let newName = $state("");
  let inviteCode = $state("");
  let error = $state("");
  let confirmingDelete = $state<string | null>(null);
  let deleteName = $state("");
  let deleting = $state(false);

  // The delete confirmation row closes on Escape, as pressing its Delete action again does.
  $effect(() => {
    if (confirmingDelete === null) return;
    return escapeCoordinator.register(ESCAPE_PRIORITY.OVERLAY, () => (confirmingDelete = null));
  });
  /** True while the create-world request is in flight; disables the submit button and relabels it. */
  let creating = $state(false);
  /** True while the invite-redemption request is in flight; disables the submit button and relabels it. */
  let joining = $state(false);
  /** One-line progress notice naming the world and role being entered or joined; empty when idle. */
  let status = $state("");
  /** True once an enter was requested; the shell navigates away, so the enter buttons stay disabled. */
  let entering = $state(false);
  /** The row menu of one world while it is open; `null` when closed. */
  let rowMenu = $state<ContextMenuRequest | null>(null);

  /**
   * Enter `world`: show a one-line notice naming the world and role, disable the
   * enter buttons so a second tap cannot fire a second navigation, and hand off to `onEnter`.
   * @param world The world picked from the list.
   * @example
   * ```
   * // module-private; not part of the public API — bound to the row's enter button
   * declare const world: WorldEntry;
   * enter(world);
   * ```
   */
  function enter(world: WorldEntry) {
    entering = true;
    status = t("worlds.entering", { name: world.name, role: world.role });
    onEnter(world.id);
  }

  /**
   * Toggle `id`'s type-the-exact-name delete-confirmation row: disarms it if
   * already armed, otherwise arms it (replacing any other world's armed row —
   * only one confirmation row is open at a time). Clears the typed name and
   * any error either way.
   * @param id The world id whose delete-confirmation row is being toggled.
   * @example
   * ```
   * // module-private; not part of the public API — run by the row menu's Delete item
   * declare const world: WorldEntry;
   * armDelete(world.id);
   * ```
   */
  function armDelete(id: string) {
    confirmingDelete = confirmingDelete === id ? null : id;
    deleteName = "";
    error = "";
  }

  /**
   * Delete `world`, guarded by two independent legs: the typed name must
   * match `world.name` exactly (`deleteName`, armed by `armDelete`), AND
   * `deleting` re-entrancy-guards against a second submit while the request
   * is in flight. Either leg failing is a silent no-op — this is the only
   * confirmation guard in the delete path; `deleteWorld` itself performs
   * none. On failure, the thrown message is discarded in favor of a generic
   * error (`worlds.errorDelete`).
   * @param world The world to delete, matched against the typed confirmation.
   * @example
   * ```
   * // module-private; not part of the public API — bound to the confirm form
   * declare const world: WorldEntry;
   * confirmDelete(world);
   * ```
   */
  async function confirmDelete(world: WorldEntry) {
    if (deleteName !== world.name || deleting) return;
    deleting = true;
    error = "";
    try {
      await deleteWorld(world.id);
      confirmingDelete = null;
      deleteName = "";
      await refresh();
    } catch {
      error = t("worlds.errorDelete");
    } finally {
      deleting = false;
    }
  }

  /**
   * (Re)load the world list. On failure, the thrown message is discarded in
   * favor of a generic error (`worlds.errorLoad`); `worlds` is left at its
   * previous value.
   * @example
   * ```
   * // module-private; not part of the public API — called on mount and after
   * // create/delete/redeem
   * refresh();
   * ```
   */
  async function refresh() {
    try {
      worlds = await listWorlds();
    } catch {
      error = t("worlds.errorLoad");
    } finally {
      loaded = true;
    }
  }
  refresh();

  /**
   * Handle the create-world form submit: create the world, refresh the list,
   * then enter it. On failure, the thrown message is discarded in favor of a
   * generic error (`worlds.errorCreate`).
   * @param e The form's submit event.
   * @example
   * ```
   * // module-private; not part of the public API — bound to <form onsubmit>
   * declare const event: SubmitEvent;
   * create(event);
   * ```
   */
  async function create(e: SubmitEvent) {
    e.preventDefault();
    if (!newName.trim() || creating) return;
    error = "";
    creating = true;
    try {
      const w = await createWorld(newName.trim());
      newName = "";
      await refresh();
      onEnter(w.id);
    } catch {
      error = t("worlds.errorCreate");
    } finally {
      creating = false;
    }
  }

  /**
   * Handle the invite-redemption form submit. Unlike `refresh`/`create`/
   * `confirmDelete`, this has no `try`/`catch`: `acceptInvite` collapses every
   * HTTP-level rejection to `null` one layer down, so there is no thrown
   * message to discard. See `acceptInvite`'s doc — the
   * statement of record for the no-oracle rationale, and the only place that
   * enumerates the rejection cases. The generic error shown here
   * (`worlds.errorRedeem`) reflects that collapse; it is not a choice this
   * function makes.
   *
   * A network-level `fetch` rejection is NOT covered: neither `postJson` nor
   * `acceptInvite` catches one, so it propagates out of this handler as an
   * unhandled rejection — where the three `catch` paths above would absorb it.
   * @param e The form's submit event.
   * @example
   * ```
   * // module-private; not part of the public API — bound to <form onsubmit>
   * declare const event: SubmitEvent;
   * redeem(event);
   * ```
   */
  async function redeem(e: SubmitEvent) {
    e.preventDefault();
    if (!inviteCode.trim() || joining) return;
    error = "";
    joining = true;
    try {
      const world = await acceptInvite(inviteCode.trim());
      if (!world) {
        error = t("worlds.errorRedeem");
        return;
      }
      status = t("worlds.joined", { name: world.name, role: world.role });
      inviteCode = "";
      await refresh();
      onEnter(world.id);
    } finally {
      joining = false;
    }
  }
</script>

{#snippet createSection(primary: boolean)}
  <section aria-labelledby="create-world-heading">
    <h2 id="create-world-heading">{t("worlds.createHeading")}</h2>
    <form onsubmit={create}>
      <label class="field">
        {t("worlds.newName")}
        <input bind:value={newName} />
      </label>
      <button type="submit" class:btn-primary={primary} disabled={creating}>
        {creating ? t("worlds.creating") : t("worlds.create")}
      </button>
    </form>
  </section>
{/snippet}

{#snippet joinSection(primary: boolean)}
  <section aria-labelledby="join-world-heading">
    <h2 id="join-world-heading">{t("worlds.joinHeading")}</h2>
    <form class="redeem" onsubmit={redeem}>
      <label class="field">
        {t("worlds.redeemCode")}
        <input class="code" bind:value={inviteCode} autocomplete="off" />
      </label>
      <button type="submit" class:btn-primary={primary} disabled={joining}>
        {joining ? t("worlds.joining") : t("worlds.redeem")}
      </button>
    </form>
  </section>
{/snippet}

<main class="entry">
  <h1>{t("worlds.title")}</h1>
  <ul>
    {#each worlds as world (world.id)}
      <li>
        <div class="row">
          <button class="enter btn-primary" disabled={entering} onclick={() => enter(world)}>
            <span class="label">{world.name} <small>({world.role})</small></span>
            <span class="chevron" aria-hidden="true">›</span>
          </button>
          {#if world.role === "gm"}
            <RowMenuButton
              getItems={() => [{ id: "delete", labelKey: "worlds.delete", danger: true, action: () => armDelete(world.id) }]}
              label={t("worlds.actions")}
              onOpen={(request) => (rowMenu = request)}
              outlined
            />
          {/if}
        </div>
        {#if confirmingDelete === world.id}
          <form
            class="confirm-delete"
            onsubmit={(e) => {
              e.preventDefault();
              confirmDelete(world);
            }}
          >
            <label>
              {t("worlds.deleteTypeName")}
              <input bind:value={deleteName} placeholder={world.name} />
            </label>
            <button type="submit" class="btn-danger-filled" disabled={deleteName !== world.name || deleting}>
              {t("worlds.deleteConfirm")}
            </button>
          </form>
        {/if}
      </li>
    {/each}
    {#if worlds.length === 0}<li class="empty">{t("worlds.empty")}</li>{/if}
  </ul>
  {#if error}<p role="alert">{error}</p>{/if}
  {#if status}<p role="status">{status}</p>{/if}
  <!-- A user with no worlds is most likely joining by invite, so that form leads and Create goes quiet; with worlds the order and emphasis flip back. -->
  {#if loaded && worlds.length === 0}
    {@render joinSection(true)}
    {@render createSection(false)}
  {:else}
    {@render createSection(true)}
    {@render joinSection(false)}
  {/if}
  {#if rowMenu}
    <ContextMenu items={rowMenu.items} x={rowMenu.x} y={rowMenu.y} onClose={() => (rowMenu = null)} />
  {/if}
</main>

<style lang="scss">
  .entry {
    max-width: 22rem;
    width: 100%;
    margin: 0;
    display: grid;
    gap: var(--space-4);
    padding: var(--space-6);
    background: var(--surface-raised);
    border: 1px solid var(--border);
    border-radius: var(--radius-2);
  }
  /* The list has no default block margins, so the grid gap alone sets the space under the title. */
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--gap-row);
  }
  /* A full spacing step between the enter button and the row menu button keeps a miss-tap off the menu. */
  li .row {
    display: flex;
    gap: var(--space-4);
    align-items: stretch;
  }
  li .row .enter {
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
    text-align: left;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--gap-group);
  }
  li .row .enter .chevron {
    flex: none;
    color: var(--on-accent);
  }
  /* A section groups one heading with its form; the heading sits close to the form it names. */
  section {
    display: grid;
    gap: var(--gap-group);
  }
  h2 {
    margin: 0;
    font-size: var(--font-size-md);
  }
  .confirm-delete {
    display: flex;
    gap: var(--gap-group);
    flex-wrap: wrap;
    align-items: end;
    margin-top: var(--gap-group);
  }
  /* A wrapped row's label takes the full line when the card is too narrow for it and the button. */
  .confirm-delete label {
    flex: 1 1 10rem;
    min-width: 0;
    display: grid;
    gap: var(--gap-group);
  }
  /* An input fills its label's width and may shrink below its intrinsic width, so it never spills past the label into a neighbouring button. */
  label input {
    width: 100%;
    min-width: 0;
  }
  @media (pointer: coarse) {
    button.btn-danger-filled {
      min-height: var(--input-height-coarse);
    }
  }
  .empty {
    color: var(--text-muted);
  }
  form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: end;
  }
  /* The invite code is long: its field takes a full row and the button wraps below, so the pasted code stays checkable. */
  .redeem .field {
    flex-basis: 100%;
  }
  .code {
    font-family: var(--font-mono);
  }
  .field {
    flex: 1;
    display: grid;
    gap: var(--gap-group);
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
</style>
