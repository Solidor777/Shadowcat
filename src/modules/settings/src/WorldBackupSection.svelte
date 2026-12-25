<script lang="ts">
  import { createWorldBackup, listBackupTypes, type NewWorldBackup } from "@shadowcat/core";
  import { Select, docTypeLabel, getAppContext, notifyBackedUp, showBackups, type BackupNavTarget, type SelectOption } from "@shadowcat/ui-kit";
  import BackupForm from "./BackupForm.svelte";
  import { withNotice } from "./backupRun";

  const ctx = getAppContext();
  const t = ctx.t;

  /** The choice that backs up every document; no document type is named `""`. */
  const WORLD = "";

  let types = $state.raw<Awaited<ReturnType<typeof listBackupTypes>>>([]);
  let chosen = $state(WORLD);

  const options: SelectOption[] = $derived([
    { value: WORLD, label: t("settings.backups.all") },
    ...types.map(({ doc_type, count }) => {
      const label = docTypeLabel(t, doc_type, true);
      return { value: doc_type, label: t("settings.backups.typeCount", { type: label.charAt(0).toLocaleUpperCase() + label.slice(1), count }) };
    }),
  ]);

  /**
   * Reads which types the world holds now.
   * @returns Once the choice lists them; a failed read keeps the last list.
   * @example
   * ```
   * await readTypes();
   * ```
   */
  async function readTypes(): Promise<void> {
    try {
      types = await listBackupTypes(ctx.world);
    } catch {
      return;
    }
    if (!types.some((type) => type.doc_type === chosen)) chosen = WORLD;
  }
  void readTypes();

  /**
   * Reads the types again when focus comes to the choice from outside it: the panel stays mounted
   * while documents are made and deleted elsewhere.
   * @param event The focus event.
   * @example
   * ```
   * declare const event: FocusEvent;
   * refresh(event);
   * ```
   */
  function refresh(event: FocusEvent): void {
    const choice = event.currentTarget as HTMLElement;
    if (!choice.contains(event.relatedTarget as Node | null)) void readTypes();
  }

  /** What the backup browser is asked to show for the choice. */
  const target: BackupNavTarget = $derived(chosen === WORLD ? { scope: "world" } : { docType: chosen });

  /**
   * Backs up what is chosen.
   * @param name The backup's name; without one, the server names it.
   * @returns `true` when the server answered with a backup.
   * @example
   * ```
   * await backUp("Before the fight");
   * ```
   */
  async function backUp(name: string | undefined): Promise<boolean> {
    const scope: NewWorldBackup["scope"] = chosen === WORLD ? { kind: "world" } : { kind: "type", doc_type: chosen };
    const made = await withNotice(ctx, "settings.backups.running", "backupMenu.failed", () => createWorldBackup(ctx.world, { scope, name }));
    if (made) notifyBackedUp(ctx, made, target);
    return made !== null;
  }
</script>

<BackupForm hint={t("settings.backups.worldHint")} onbackup={backUp} onrestore={() => showBackups(ctx, target)}>
  {#snippet choice()}
    <span class="choice" onfocusin={refresh}>
      <Select label={t("settings.backups.what")} {options} value={chosen} onchange={(next) => (chosen = next)} />
    </span>
  {/snippet}
</BackupForm>

<style lang="scss">
  .choice {
    display: inline-flex;
    max-width: 100%;
    min-width: 0;
  }
</style>
