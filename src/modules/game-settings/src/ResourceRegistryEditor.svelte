<script lang="ts">
  import { createSubscriber } from "svelte/reactivity";
  import { getContext } from "svelte";
  import { getAppContext, Select, SettingsRow, saveOnLeave, SETTINGS_SAVED_KEY, type SettingsSaved } from "@shadowcat/ui-kit";
  import { coerceFormula } from "@shadowcat/formula";
  import { buildUpdate, type WireDocument, type ResourceRegistryEngine, type Resource, type ResourceBinding } from "@shadowcat/core";

  const ctx = getAppContext();
  // Present inside a `SettingsLayout`; a dispatched write shows its "Saved" note.
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  const subscribe = createSubscriber((update) => ctx.documents.subscribe(update));
  const registry = $derived.by((): WireDocument | undefined => {
    subscribe();
    return ctx.documents.query("resource-registry")[0];
  });
  const entries = $derived.by((): [string, Resource][] => {
    const eng = registry?.engine as ResourceRegistryEngine | undefined;
    return Object.entries(eng?.resources ?? {}).sort((a, b) => a[1].order - b[1].order);
  });

  let errors = $state<Record<string, string | null>>({});

  /** Writes ONE field of a resource entry (name, order, or a binding sub-path), reading the raw
   * currently-stored value as the OCC pre-image.
   * @param key The resource's registry key.
   * @param path The field's JSON-pointer path suffix under `/engine/resources/<key>`.
   * @param old The field's real current stored value.
   * @param value The new value to write.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every field control below
   * writeField("movement", "/name", "movement", "Movement");
   * ```
   */
  function writeField(key: string, path: string, old: unknown, value: unknown): void {
    if (!registry) return;
    ctx.dispatchIntent([buildUpdate(registry.id, [{ path: `/engine/resources/${key}${path}`, old, value }])]);
    saved?.mark();
  }

  /** Coerces a formula-bearing input's text and writes it, or surfaces the inline error for
   * `errKey` and skips the write when the text is neither a number nor a valid formula.
   * @param key The resource's registry key.
   * @param errKey The `errors` map key this field's inline error is tracked under.
   * @param path The field's JSON-pointer path suffix under `/engine/resources/<key>`.
   * @param old The field's real current stored value.
   * @param text The raw input value.
   * @example
   * ```
   * // private function; not part of the public API — invoked from every formula input's onchange
   * onFormulaInput("movement", "movement:max", "/binding/max", 0, "speed");
   * ```
   */
  function onFormulaInput(key: string, errKey: string, path: string, old: unknown, text: string): void {
    const coerced = coerceFormula(text);
    if (typeof coerced === "object") {
      errors[errKey] = ctx.t("gameSettings.resources.invalid", { detail: text });
      return;
    }
    errors[errKey] = null;
    writeField(key, path, old, coerced);
  }

  /** Kind switch: one whole-object write at the entry's `binding` path, replacing the binding
   * with the new kind's defaults — `name`/`order` are untouched since they live at sibling
   * paths, not inside the binding object being replaced.
   * @param key The resource's registry key.
   * @param oldBinding The raw currently-stored binding (the OCC pre-image).
   * @param kind The newly-selected binding kind.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the kind select's onchange
   * switchKind("movement", { kind: "mirror", value: 0 }, "tracked");
   * ```
   */
  function switchKind(key: string, oldBinding: ResourceBinding, kind: ResourceBinding["kind"]): void {
    const next: ResourceBinding =
      kind === "mirror"
        ? { kind: "mirror", value: 0 }
        : { kind: "tracked", max: 0, recover: { turn_start: 0, turn_end: 0, round_start: 0, round_end: 0 } };
    writeField(key, "/binding", oldBinding, next);
  }

  let newKey = $state("");
  let addError = $state<string | null>(null);
  const KEY_SHAPE = /^[a-z][a-z0-9_-]*$/;

  /** Validates the new-entry key (shape + uniqueness against the current registry) and, if
   * valid, dispatches the whole-entry write with `old: null`.
   * @example
   * ```
   * // private function; not part of the public API — invoked from the "Add" button
   * add();
   * ```
   */
  function add(): void {
    if (!registry) return;
    const key = newKey.trim();
    if (!KEY_SHAPE.test(key)) {
      addError = ctx.t("gameSettings.resources.keyShape");
      return;
    }
    const eng = registry.engine as ResourceRegistryEngine;
    if (key in eng.resources) {
      addError = ctx.t("gameSettings.resources.keyTaken");
      return;
    }
    addError = null;
    const order = Object.keys(eng.resources).length;
    const entry: Resource = { name: key, order, binding: { kind: "mirror", value: 0 } };
    ctx.dispatchIntent([buildUpdate(registry.id, [{ path: `/engine/resources/${key}`, old: null, value: entry }])]);
    saved?.mark();
    newKey = "";
  }

  /** Rewrites the whole `resources` map without the removed key (the `ConditionsPanel.remove`
   * shape — a per-key removal has no `remove: true` leaf form here since the map itself, not a
   * leaf, is the unit the OCC pre-image is read from).
   * @param key The resource's registry key to remove.
   * @example
   * ```
   * // private function; not part of the public API — invoked from each row's remove button
   * remove("gold");
   * ```
   */
  function remove(key: string): void {
    if (!registry) return;
    const eng = registry.engine as ResourceRegistryEngine;
    const next = { ...eng.resources };
    delete next[key];
    ctx.dispatchIntent([buildUpdate(registry.id, [{ path: "/engine/resources", old: eng.resources, value: next }])]);
    saved?.mark();
  }
</script>

{#snippet textRow(label: string, ariaLabel: string, value: string, onchange: (text: string) => void, error: string | undefined)}
  <SettingsRow {label}>
    <input type="text" aria-label={ariaLabel} {value} onchange={(e) => onchange((e.currentTarget as HTMLInputElement).value)} />
  </SettingsRow>
  {#if error}<p class="error">{error}</p>{/if}
{/snippet}

{#if ctx.role === "gm" && registry}
  {#each entries as [key, entry] (key)}
    <fieldset>
      <legend>{key}</legend>
      {@render textRow(ctx.t("gameSettings.resources.name"), ctx.t("gameSettings.resources.nameFor", { key }), entry.name, (text) => writeField(key, "/name", entry.name, text), undefined)}
      <SettingsRow label={ctx.t("gameSettings.resources.order")}>
        <input
          type="number" step="1"
          aria-label={ctx.t("gameSettings.resources.orderFor", { key })}
          use:saveOnLeave={{ target: `${registry.id}#${key}`, value: String(entry.order), save: (_, typed) => writeField(key, "/order", entry.order, Number(typed)) }}
        />
      </SettingsRow>
      <SettingsRow label={ctx.t("gameSettings.resources.kind")}>
        <Select
          label={ctx.t("gameSettings.resources.kindFor", { key })}
          options={[{ value: "mirror", label: ctx.t("gameSettings.resources.mirror") }, { value: "tracked", label: ctx.t("gameSettings.resources.tracked") }]}
          value={entry.binding.kind}
          onchange={(picked) => switchKind(key, entry.binding, picked as ResourceBinding["kind"])}
        />
      </SettingsRow>

      {#if entry.binding.kind === "mirror"}
        {@const binding = entry.binding}
        {@render textRow(ctx.t("gameSettings.resources.value"), ctx.t("gameSettings.resources.valueFor", { key }), String(binding.value), (text) => onFormulaInput(key, key + ":value", "/binding/value", binding.value, text), errors[key + ":value"] ?? undefined)}
      {:else}
        {@const binding = entry.binding}
        {@render textRow(ctx.t("gameSettings.resources.max"), ctx.t("gameSettings.resources.maxFor", { key }), String(binding.max), (text) => onFormulaInput(key, key + ":max", "/binding/max", binding.max, text), errors[key + ":max"] ?? undefined)}
        {#each [["turnStart", "turn_start"], ["turnEnd", "turn_end"], ["roundStart", "round_start"], ["roundEnd", "round_end"]] as [labelKey, field] (field)}
          {@const old = binding.recover[field as keyof typeof binding.recover]}
          {@render textRow(ctx.t("gameSettings.resources." + labelKey), ctx.t("gameSettings.resources." + labelKey + "For", { key }), String(old), (text) => onFormulaInput(key, key + ":" + field, "/binding/recover/" + field, old, text), errors[key + ":" + field] ?? undefined)}
        {/each}
      {/if}

      <button type="button" aria-label={ctx.t("gameSettings.resources.removeFor", { key })} onclick={() => remove(key)}>{ctx.t("gameSettings.resources.remove")}</button>
    </fieldset>
  {/each}

  <SettingsRow label={ctx.t("gameSettings.resources.key")}>
    <input
      type="text"
      aria-label={ctx.t("gameSettings.resources.key")}
      value={newKey}
      onchange={(e) => (newKey = (e.currentTarget as HTMLInputElement).value)}
    />
  </SettingsRow>
  <button type="button" onclick={add}>{ctx.t("gameSettings.resources.add")}</button>
  {#if addError}<p class="error">{addError}</p>{/if}
{/if}

<style lang="scss">
  input:where(:not([type="checkbox"], [type="radio"])),
  button {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
  fieldset {
    display: grid;
    gap: var(--gap-row);
    margin: 0 0 var(--gap-row);
    border: 1px solid var(--border);
    border-radius: var(--radius-1);
  }
  .error {
    margin: 0;
    color: var(--danger);
  }
</style>