<script lang="ts">
  import type { Snippet } from "svelte";
  import { getAppContext } from "@shadowcat/ui-kit";

  let {
    hint,
    onbackup,
    onrestore,
    choice,
  }: {
    /** One line saying what a backup holds and what it leaves alone. */
    hint: string;
    /** Makes a backup under the typed name, or without one; resolves `true` when it was made. */
    onbackup: (name: string | undefined) => Promise<boolean>;
    /** Shows the saved copies; without it there is no "Restore" button. */
    onrestore?: () => void;
    /** A control above the name field. */
    choice?: Snippet;
  } = $props();

  const { t } = getAppContext();
  let name = $state("");
  let busy = $state(false);

  /**
   * Backs up, and empties the name field once the backup is made.
   * @param event The form's submit event.
   * @returns Once the server answered.
   * @example
   * ```
   * declare const event: SubmitEvent;
   * await submit(event);
   * ```
   */
  async function submit(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    busy = true;
    if (await onbackup(name.trim() || undefined)) name = "";
    busy = false;
  }
</script>

<form class="backup-form" onsubmit={submit}>
  <p class="hint">{hint}</p>
  {@render choice?.()}
  <input type="text" bind:value={name} placeholder={t("settings.backups.name")} aria-label={t("settings.backups.name")} />
  <div class="buttons">
    <button type="submit" class="btn-primary" disabled={busy}>{t("settings.backups.backUp")}</button>
    {#if onrestore}
      <button type="button" onclick={onrestore}>{t("settings.backups.restore")}</button>
    {/if}
  </div>
</form>

<style lang="scss">
  .backup-form {
    display: grid;
    gap: var(--gap-group);
    justify-items: start;
  }
  .hint {
    margin: 0;
    color: var(--text-muted);
  }
  input:where(:not([type="checkbox"], [type="radio"])) {
    width: 100%;
    max-width: 20rem;
    min-width: 0;
  }
  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: var(--gap-group);
  }
  @media (pointer: coarse) {
    input:where(:not([type="checkbox"], [type="radio"])),
    button,
    .backup-form :global(.sc-select) {
      min-height: var(--input-height-coarse);
    }
  }
</style>
