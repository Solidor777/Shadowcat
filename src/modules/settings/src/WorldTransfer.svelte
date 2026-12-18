<script lang="ts">
  import { getAppContext, LiveRegion } from "@shadowcat/ui-kit";
  import { exportWorld, importWorld, type LeftOutAsset } from "@shadowcat/core";

  // Server-administration surface: both routes are gated on ServerRole::Admin server-side;
  // rendering is gated on `serverRole` (never `role`), which is advisory only. Mounted through the
  // settings-section contract, so the host supplies the heading.
  const { t, plural, serverRole, world } = getAppContext();

  /** How long the temporary download link's object URL stays valid. Revoking it right after the
   * click cancels the download in Safari on iPad. */
  const EXPORT_URL_LIFETIME_MS = 60_000;

  /** Whether an export is in flight. */
  let exporting = $state(false);
  /** Whether an import is in flight. */
  let importing = $state(false);
  /** The text of the last failure, already translated, or `null`. */
  let error = $state<string | null>(null);
  /** The last import's outcome, or `null` when none succeeded since the last action. */
  let imported = $state<{
    /** Member rows the import dropped for want of an account. */
    members: number;
    /** Fog rows the import dropped for want of an account. */
    fog: number;
    /** The files the import left out, each with its name and the reason. */
    leftOut: LeftOutAsset[];
  } | null>(null);
  /** The text the live region announces, written when a result arrives. */
  let announcement = $state("");

  /**
   * Downloads the open world as `world-<id>.tar` through a temporary link. A failure is shown on
   * `error` and leaves the page as it was.
   * @returns Resolves once `error`/`announcement` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the Export button
   * await exportThisWorld();
   * ```
   */
  async function exportThisWorld(): Promise<void> {
    exporting = true;
    error = null;
    imported = null;
    try {
      const blob = await exportWorld(world);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `world-${world}.tar`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), EXPORT_URL_LIFETIME_MS);
      announcement = t("settings.worldTransfer.exported");
    } catch (e) {
      error = t("settings.worldTransfer.exportError", { message: e instanceof Error ? e.message : String(e) });
      announcement = error;
    } finally {
      exporting = false;
    }
  }

  /**
   * Imports the chosen file, then clears the file field so the same file can be chosen again. A
   * failure is shown on `error` and leaves the page as it was.
   * @param event The change event of the file field.
   * @returns Resolves once `imported`/`error`/`announcement` reflect the outcome; never rejects.
   * @example
   * ```
   * // private function; not part of the public API — wired to the file field
   * declare const event: Event;
   * await importChosen(event);
   * ```
   */
  async function importChosen(event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const chosen = input.files?.[0];
    input.value = "";
    if (chosen === undefined) return;
    importing = true;
    error = null;
    imported = null;
    try {
      const summary = await importWorld(chosen);
      imported = { members: summary.skipped_members, fog: summary.skipped_fog, leftOut: summary.left_out };
      announcement = t("settings.worldTransfer.imported");
    } catch (e) {
      error = t("settings.worldTransfer.importError", { message: e instanceof Error ? e.message : String(e) });
      announcement = error;
    } finally {
      importing = false;
    }
  }
</script>

{#if serverRole === "admin"}
  <div class="world-transfer">
    <LiveRegion message={announcement} />
    <div class="action">
      <button type="button" class="btn-primary" data-testid="world-export" onclick={exportThisWorld} disabled={exporting}>
        {t("settings.worldTransfer.export")}
      </button>
      <p class="hint">{t("settings.worldTransfer.exportWarning")}</p>
    </div>
    <div class="action">
      <label class="file">
        <span>{t("settings.worldTransfer.import")}</span>
        <input type="file" data-testid="world-import-input" accept=".tar,application/x-tar" onchange={importChosen} disabled={importing} />
      </label>
      <p class="hint">{t("settings.worldTransfer.importHint")}</p>
    </div>
    {#if error}
      <p class="error">{error}</p>
    {/if}
    {#if imported}
      <p class="ok">{t("settings.worldTransfer.imported")}</p>
      {#if imported.members > 0}
        <p class="hint">
          {plural("settings.worldTransfer.skippedMembers", imported.members, { n: imported.members })}
        </p>
      {/if}
      {#if imported.fog > 0}
        <p class="hint">{plural("settings.worldTransfer.skippedFog", imported.fog, { n: imported.fog })}</p>
      {/if}
      {#if imported.leftOut.length > 0}
        <p class="hint">{plural("settings.worldTransfer.leftOut", imported.leftOut.length, { n: imported.leftOut.length })}</p>
        <ul class="left-out">
          {#each imported.leftOut as file (file.name + file.reason)}
            <li>{t("settings.worldTransfer.leftOutItem", { name: file.name, reason: file.reason })}</li>
          {/each}
        </ul>
      {/if}
    {/if}
  </div>
{/if}

<style lang="scss">
  .world-transfer {
    display: grid;
    gap: var(--gap-row);
    justify-items: start;
  }
  .action {
    display: grid;
    gap: var(--gap-group);
    justify-items: start;
  }
  .file {
    display: grid;
    gap: var(--gap-group);
  }
  .error {
    color: var(--danger);
  }
  .hint {
    color: var(--text-muted);
  }
  p {
    margin: 0;
  }
  .left-out {
    margin: 0;
    padding-inline-start: 1.25em;
    color: var(--text-muted);
  }
  @media (pointer: fine) {
    button {
      min-height: 32px;
    }
  }
  @media (pointer: coarse) {
    button,
    input[type="file"] {
      min-height: var(--input-height-coarse);
      min-width: var(--input-height-coarse);
    }
  }
</style>
