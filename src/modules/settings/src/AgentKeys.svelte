<script lang="ts">
  import { tick } from "svelte";
  import { getAppContext, confirmDialog, EmptyState, LiveRegion, TextBox, copyText } from "@shadowcat/ui-kit";
  import { apiPath, createAgentKey, listAgentKeys, revokeAgentKey, type AgentKeyView, type MintedAgentKey } from "@shadowcat/core";

  // GM surface: the signed-in user's own agent keys. A program sends a key to this world's agent
  // door and can then do here what this GM can. The server checks GM on every request, so the
  // role test below only decides what is drawn.
  const { t, role, world, notify } = getAppContext();

  /** The longest key name the server takes. */
  const MAX_LABEL_CHARS = 64;

  let label = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let keys = $state<AgentKeyView[]>([]);
  // Whether a list read has succeeded, so an unread list is not shown as an empty one.
  let loaded = $state(false);
  // The key just made. The server stores only a hash of it, so it is shown until the list is next
  // read and cannot be shown again.
  let made = $state<MintedAgentKey | null>(null);
  // The made key's block; scrolled into view so the one-time key is not left below the fold.
  let resultEl = $state<HTMLElement | null>(null);
  // The two read-only fields; one is selected when its clipboard write fails.
  let keyEl = $state<HTMLTextAreaElement | undefined>(undefined);
  let commandEl = $state<HTMLTextAreaElement | undefined>(undefined);
  // True after a failed copy; shows the manual-copy line.
  let copyFailed = $state(false);
  // The text the live region announces.
  let announcement = $state("");

  /** The terminal line that adds this world's agent door to Claude Code, with the made key. */
  const command = $derived(
    made === null
      ? ""
      : `claude mcp add --transport http shadowcat "${location.origin}${apiPath(`/api/worlds/${world}/mcp`)}" --header "Authorization: Bearer ${made.key}"`,
  );

  $effect(() => {
    if (made && resultEl) resultEl.scrollIntoView({ block: "nearest" });
  });

  /**
   * Shows an error and announces its text through the live region.
   * @param reason The caught value; an `Error`'s message is used, anything else is stringified.
   * @returns Nothing.
   * @example
   * ```
   * // private function; not part of the public API — called from each catch below
   * fail(new Error("offline"));
   * ```
   */
  function fail(reason: unknown): void {
    error = reason instanceof Error ? reason.message : String(reason);
    announcement = t("settings.agents.error", { message: error });
  }

  /**
   * Clears the error and the announced text, flushed so a repeated result is announced again.
   * @returns Resolves once the cleared text is in the document.
   * @example
   * ```
   * // private function; not part of the public API — called before each request
   * await reset();
   * ```
   */
  async function reset(): Promise<void> {
    error = null;
    copyFailed = false;
    announcement = "";
    await tick();
  }

  /**
   * Reads the key list again, dropping any key shown from before.
   * @returns Resolves once `keys` or `error` reflects the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — run at mount and after each change
   * await reload();
   * ```
   */
  async function reload(): Promise<void> {
    made = null;
    try {
      keys = await listAgentKeys();
      loaded = true;
    } catch (err) {
      fail(err);
    }
  }
  if (role === "gm") void reload();

  /**
   * Makes a key under the typed name and shows it above the list.
   * @param e The form's submit event.
   * @returns Resolves once the key or the error is shown; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the form's onsubmit
   * declare const submitEvent: SubmitEvent;
   * await create(submitEvent);
   * ```
   */
  async function create(e: SubmitEvent): Promise<void> {
    e.preventDefault();
    const name = label.trim();
    if (name === "" || busy) return;
    busy = true;
    await reset();
    try {
      const fresh = await createAgentKey(name);
      label = "";
      await reload();
      made = fresh;
      announcement = t("settings.agents.made");
    } catch (err) {
      fail(err);
    } finally {
      busy = false;
    }
  }

  /**
   * Revokes a key after a confirm dialog, then reads the list again.
   * @param key The key to revoke.
   * @returns Resolves once the dialog is answered and the outcome is shown; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to each row's button
   * declare const key: AgentKeyView;
   * await revoke(key);
   * ```
   */
  async function revoke(key: AgentKeyView): Promise<void> {
    const confirmed = await confirmDialog(
      { t },
      {
        titleKey: "settings.agents.revokeTitle",
        messageKey: "settings.agents.revokeConfirm",
        messageParams: { name: key.label },
        confirmLabelKey: "settings.agents.revoke",
        cancelLabelKey: "settings.agents.cancel",
        danger: true,
      },
    );
    if (!confirmed) return;
    await reset();
    try {
      await revokeAgentKey(key.id);
      await reload();
    } catch (err) {
      fail(err);
    }
  }

  /**
   * Copies a shown text; on failure shows the manual-copy line and selects its field.
   * @param text The text to copy.
   * @param field The read-only field that holds it.
   * @returns Resolves once the outcome is shown; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to both Copy buttons
   * await copy("sck_1", undefined);
   * ```
   */
  async function copy(text: string, field: HTMLTextAreaElement | undefined): Promise<void> {
    await reset();
    if (await copyText(text)) {
      notify(t("settings.agents.copied"));
      return;
    }
    copyFailed = true;
    announcement = t("settings.agents.copyFailed");
    field?.focus();
    field?.select();
  }
</script>

{#if role === "gm"}
  <section class="agent-keys">
    <h3 class="section-title">{t("settings.agents.title")}</h3>
    <LiveRegion message={announcement} />
    <form onsubmit={create}>
      <label>
        {t("settings.agents.name")}
        <input bind:value={label} maxlength={MAX_LABEL_CHARS} autocomplete="off" required />
      </label>
      <button type="submit" class="btn-primary" disabled={busy || label.trim() === ""}>
        {t("settings.agents.create")}
      </button>
    </form>
    {#if made}
      <div class="result" bind:this={resultEl}>
        <p>{t("settings.agents.made")}</p>
        <TextBox
          class="secret"
          readonly
          rows={2}
          aria-label={t("settings.agents.key")}
          data-testid="agent-key"
          value={made.key}
          bind:element={keyEl}
          onfocus={(e) => e.currentTarget.select()}
        />
        <button type="button" onclick={() => copy(made!.key, keyEl)}>{t("settings.agents.copy")}</button>
        <p>{t("settings.agents.paste")}</p>
        <TextBox
          class="secret"
          readonly
          rows={4}
          aria-label={t("settings.agents.command")}
          data-testid="agent-command"
          value={command}
          bind:element={commandEl}
          onfocus={(e) => e.currentTarget.select()}
        />
        <button type="button" onclick={() => copy(command, commandEl)}>{t("settings.agents.copy")}</button>
        {#if copyFailed}
          <p class="error">{t("settings.agents.copyFailed")}</p>
        {/if}
      </div>
    {/if}
    {#if error}
      <p class="error">{t("settings.agents.error", { message: error })}</p>
    {/if}
    <ul>
      {#each keys as key (key.id)}
        <li>
          <span class="name">{key.label}</span>
          <span class="used">
            {t("settings.agents.lastUsed", {
              when: key.last_used_at === null ? t("settings.agents.never") : new Date(key.last_used_at).toLocaleString(),
            })}
          </span>
          <button type="button" class="btn-danger" onclick={() => revoke(key)}>{t("settings.agents.revoke")}</button>
        </li>
      {/each}
      {#if loaded && keys.length === 0}
        <li class="empty"><EmptyState icon="agent" message={t("settings.agents.empty")} /></li>
      {/if}
    </ul>
  </section>
{/if}

<style lang="scss">
  .agent-keys {
    display: grid;
    /* The column shrinks below a field's natural width, so a narrow dock does not clip it. */
    grid-template-columns: minmax(0, 1fr);
    gap: var(--gap-row);
    justify-items: start;
  }
  form {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: end;
  }
  label {
    display: grid;
    gap: var(--gap-group);
    max-width: 100%;
  }
  input {
    width: 100%;
    min-width: 0;
  }
  p {
    margin: 0;
  }
  .error {
    color: var(--danger);
  }
  .result {
    display: grid;
    gap: var(--gap-row);
    justify-self: stretch;
    justify-items: start;
  }
  .result :global(.sc-textbox.secret) {
    justify-self: stretch;
  }
  .result :global(.sc-textbox.secret textarea) {
    font-family: var(--font-mono);
    overflow-wrap: anywhere;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    justify-self: stretch;
    display: grid;
    gap: var(--gap-row);
  }
  li {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
    align-items: center;
  }
  .name {
    overflow-wrap: anywhere;
  }
  .used {
    flex: 1;
    color: var(--text-muted);
  }
  .empty {
    justify-content: center;
  }
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
