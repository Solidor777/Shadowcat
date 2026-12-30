<script lang="ts">
  import { tick } from "svelte";
  import { getAppContext, confirmDialog, CopyField, EmptyState, LiveRegion } from "@shadowcat/ui-kit";
  import { apiPath, isLoopbackHost, createAgentKey, listAgentKeys, revokeAgentKey, type AgentKeyView, type MintedAgentKey } from "@shadowcat/core";

  // GM surface: the signed-in user's own agent keys. A program sends a key to a world's agent door
  // and can then do there what this GM can, in every world this user is GM of. The server checks GM
  // on every request, so the role test below only decides what is drawn.
  const ctx = getAppContext();
  const { t, role, world } = ctx;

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
  // True after a failed copy; shows the manual-copy line.
  let copyFailed = $state(false);
  // The text the live region announces.
  let announcement = $state("");

  // Whether the page is open over https with the server's own certificate, which a program does
  // not trust unless told to.
  const ownCertificate = $derived(location.protocol === "https:" && ctx.tls?.source === "self-signed");
  // On the server's own computer the line can use http: the server answers it on the same port and
  // the key stays on the machine. A portless page address is left alone, as the default https port
  // is usually a proxy's, which does not answer http there.
  const plainLine = $derived(ownCertificate && isLoopbackHost(location.hostname) && location.port !== "");
  /** The terminal line that adds this world's agent door to Claude Code, with the made key. */
  const command = $derived.by((): string => {
    if (made === null) return "";
    const origin = plainLine ? `http://${location.host}` : location.origin;
    return `claude mcp add --transport http shadowcat "${origin}${apiPath(`/api/worlds/${world}/mcp`)}" --header "Authorization: Bearer ${made.key}"`;
  });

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
   * Shows and announces that a text could not be copied.
   * @returns Nothing.
   * @example
   * ```
   * // private function; not part of the public API — wired to both fields' copy
   * failCopy();
   * ```
   */
  function failCopy(): void {
    copyFailed = true;
    announcement = t("settings.agents.copyFailed");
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
      <div class="result" bind:this={resultEl} data-private>
        <p>{t("settings.agents.made")}</p>
        <CopyField
          value={made.key}
          label={t("settings.agents.key")}
          rows={2}
          testid="agent-key"
          copyLabel={t("settings.agents.copy")}
          copiedText={t("settings.agents.copied")}
          onbegin={reset}
          onfail={failCopy}
        />
        <p>{t("settings.agents.paste")}</p>
        {#if ownCertificate && !plainLine}
          <p>{t("settings.agents.trust")}</p>
        {/if}
        <CopyField
          value={command}
          label={t("settings.agents.command")}
          rows={4}
          testid="agent-command"
          copyLabel={t("settings.agents.copy")}
          copiedText={t("settings.agents.copied")}
          onbegin={reset}
          onfail={failCopy}
        />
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
    .result :global(button),
    button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
