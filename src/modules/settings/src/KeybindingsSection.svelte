<script lang="ts">
  import { getContext, onDestroy } from "svelte";
  import { createSubscriber } from "svelte/reactivity";
  import { describeCombo, isModifierOnly, normalizeCombo, type ModuleContext } from "@shadowcat/core";
  import { ESCAPE_PRIORITY, escapeCoordinator, getAppContext, SETTINGS_SAVED_KEY, type SettingsSaved } from "@shadowcat/ui-kit";

  let {
    keybindings,
  }: {
    /** The settings module's `ctx.keybindings`; lists every module's bindings and rebinds them. */
    keybindings: ModuleContext["keybindings"];
  } = $props();

  const { t } = getAppContext();
  // Present inside a `SettingsLayout`; a rebind or clear shows its "Saved" note.
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  // Bridges the controller's subscribe/snapshot to Svelte's reactivity, the same pattern
  // `Settings.svelte` uses for the contribution registry.
  const subscribeBindings = createSubscriber((update) => keybindings.subscribe(update));
  const bindings = $derived.by(() => {
    subscribeBindings();
    return keybindings.allBindings();
  });

  /**
   * The names of the other bindings that hold the same combo as `binding`; empty when it is unbound
   * or alone on its key. Informational only: two bindings may share a key when each acts in its own place.
   * @param binding The row's binding.
   * @returns The translated labels of the other bindings on the same combo.
   * @example
   * ```
   * // private function; not part of the public API — called once per row
   * const names = sharedWith(bindings[0]);
   * ```
   */
  function sharedWith(binding: (typeof bindings)[number]): string[] {
    if (binding.combo === null) return [];
    return bindings
      .filter((o) => o.combo === binding.combo && !(o.moduleId === binding.moduleId && o.bindingId === binding.bindingId))
      .map((o) => t(o.labelKey));
  }

  /** The binding whose next keystroke is being captured, or `null` when no capture is armed. */
  let capturing = $state<{
    /** The binding's module id. */
    moduleId: string;
    /** The binding's id within the module. */
    bindingId: string;
  } | null>(null);
  /** Removes the armed capture's window listener and Escape registration. */
  let stopCapture: (() => void) | null = null;

  /**
   * Ends an armed capture without changing any binding.
   * @example
   * ```
   * // private function; not part of the public API — wired to Escape and the Cancel button
   * cancelCapture();
   * ```
   */
  function cancelCapture(): void {
    stopCapture?.();
    stopCapture = null;
    capturing = null;
  }

  /**
   * Arms capture for one binding: the next non-modifier keystroke becomes its combo. A capture-phase
   * window listener consumes the keystroke so no other binding or handler also fires on it, and an
   * Escape registration (and the Cancel button) always leaves capture. A combo the browser or OS
   * reserves never reaches the page, so capture simply keeps waiting; Escape is the way out.
   * @param moduleId The binding's module id.
   * @param bindingId The binding's id within the module.
   * @example
   * ```
   * // private function; not part of the public API — wired to each row's change button
   * startCapture("example", "ping");
   * ```
   */
  function startCapture(moduleId: string, bindingId: string): void {
    cancelCapture();
    capturing = { moduleId, bindingId };
    /**
     * Records the first non-modifier keystroke as the armed binding's combo.
     * @param e The captured keydown.
     * @example
     * ```
     * // private closure; not part of the public API — attached to `window` while capture is armed
     * declare const onKeydown: (e: KeyboardEvent) => void;
     * window.addEventListener("keydown", onKeydown, true);
     * ```
     */
    const onKeydown = (e: KeyboardEvent): void => {
      // Escape cancels through the coordinator; a lone modifier waits for its main key.
      if (e.code === "Escape" || isModifierOnly(e)) return;
      e.preventDefault();
      e.stopPropagation();
      keybindings.rebind(moduleId, bindingId, normalizeCombo(e));
      saved?.mark();
      cancelCapture();
    };
    window.addEventListener("keydown", onKeydown, true);
    const disposeEscape = escapeCoordinator.register(ESCAPE_PRIORITY.OVERLAY, cancelCapture);
    stopCapture = () => {
      window.removeEventListener("keydown", onKeydown, true);
      disposeEscape();
    };
  }

  onDestroy(cancelCapture);
</script>

<div class="keybindings">
  {#each bindings as binding (`${binding.moduleId}:${binding.bindingId}`)}
    {@const name = t(binding.labelKey)}
    {@const shared = sharedWith(binding)}
    <div class="row" title={binding.moduleId}>
      <span class="name">{name}</span>
      <span class="combo">
        {#if capturing?.moduleId === binding.moduleId && capturing.bindingId === binding.bindingId}
          {t("settings.keybindings.prompt")}
        {:else if binding.combo === null}
          {t("settings.keybindings.unbound")}
        {:else}
          <kbd class="keycap">{describeCombo(binding.combo, t)}</kbd>
        {/if}
      </span>
      <span class="actions">
        {#if capturing?.moduleId === binding.moduleId && capturing.bindingId === binding.bindingId}
          <button type="button" onclick={cancelCapture}>{t("settings.keybindings.cancel")}</button>
        {:else}
          <button
            type="button"
            aria-label={t("settings.keybindings.rebind", { name })}
            onclick={() => startCapture(binding.moduleId, binding.bindingId)}
          >
            {t("settings.keybindings.rebindButton")}
          </button>
          <button
            type="button"
            aria-label={t("settings.keybindings.clear", { name })}
            disabled={binding.combo === null}
            onclick={() => {
              keybindings.rebind(binding.moduleId, binding.bindingId, null);
              saved?.mark();
            }}
          >
            {t("settings.keybindings.clearButton")}
          </button>
        {/if}
      </span>
      {#if shared.length > 0}
        <span class="conflict">{t("settings.keybindings.conflict", { names: shared.join(", ") })}</span>
      {/if}
    </div>
  {:else}
    <p>{t("settings.keybindings.empty")}</p>
  {/each}
</div>

<style lang="scss">
  .keybindings {
    display: grid;
    gap: var(--gap-row);
  }
  .row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .name {
    flex: 1 1 8rem;
  }
  .conflict {
    flex-basis: 100%;
    color: var(--text-muted);
    font-size: var(--font-size-sm);
  }
  .actions {
    display: flex;
    gap: var(--gap-group);
    white-space: nowrap;
  }
  .keycap {
    font-family: inherit;
    font-size: var(--font-size-sm);
    padding: 0.1rem 0.5rem;
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
    background: var(--surface-raised);
  }
  @media (pointer: coarse) {
    button {
      min-height: var(--input-height-coarse);
    }
  }
</style>
