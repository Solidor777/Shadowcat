<script lang="ts">
  import { getAppContext } from "./appContext";
  import { saveOnLeave } from "./saveOnLeave";
  import { getPointer, type WireDocument } from "@shadowcat/core";
  import { setField, setFields, unsetField } from "./sheetEdit";
  import Self from "./SystemTreeEditor.svelte";

  // `root` is the resolved value at `basePath` on `doc` (the sheet passes the live system
  // object). Editing a leaf dispatches against `doc.id` at `basePath + subpointer`, reading
  // the REAL current value as the OCC pre-image. `readOnly` (advisory `canEdit` = false)
  // disables every control; the server stays authoritative.
  // INVARIANT: `doc` must be sourced from `ctx.documents` (the optimistic view), never
  // `ctx.store` (the rollback base) — otherwise every OCC pre-image read here is stale and
  // edits spuriously conflict.
  let { doc, basePath, root, readOnly, wrapText = false }: {
    /** The document edits dispatch against. Must come from the optimistic view (see the
     * INVARIANT above); the editor never reads or writes this itself, only forwards it. */
    doc: WireDocument;
    /** The JSON-pointer path from `doc`'s write root to `root`; a leaf edit targets
     * `basePath + "/" + key`. */
    basePath: string;
    /** The resolved value at `basePath` on `doc` — an object, array, or leaf to render. */
    root: unknown;
    /** Advisory `canEdit` result for `basePath`; `true` disables every control (the server
     * remains authoritative regardless). */
    readOnly: boolean;
    /** Draws each string as wrapping text with its line breaks, so a long one reads in full. It
     * cannot be edited, so it goes with `readOnly`. */
    wrapText?: boolean;
  } = $props();

  const ctx = getAppContext();
  const t = ctx.t;

  let draftKey = $state("");
  let draftValue = $state("");
  let addError = $state<string | null>(null);
  let renameErrors = $state<Record<string, string | null>>({});

  /**
   * Coerces the author's typed initial-value text into a leaf value: a finite numeric literal
   * becomes a JSON number (so the new field is immediately usable as a formula reference target
   * — `crate::formula`'s `SystemLeafResolver` reads a leaf through `Value::as_f64`, which a
   * JSON string never satisfies), blank text becomes an empty string (the prior unconditional
   * seed, preserved as the default), and anything else is kept as the raw string.
   * @param raw - The typed initial-value text.
   * @returns The leaf value to seed the new field with.
   * @example seedValue("2"); // 2 (a number, not the string "2")
   */
  function seedValue(raw: string): unknown {
    const trimmed = raw.trim();
    if (trimmed === "") return "";
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : trimmed;
  }

  /**
   * Validates a candidate object key: non-empty, and free of both RFC-6901 pointer
   * metacharacters — the separator `/` and the escape character `~`. This editor's path
   * concatenation (`basePath + "/" + key`) applies neither `~1`/`~0` escaping nor unescaping, so
   * either character in a raw key corrupts the pointer: a literal `/` splits it into an extra
   * segment, and a literal `~` collides with the two-character escape sequences
   * (`~1`, `~0`) the server's `pointer_tokens` and this client's mirror unescape on every read —
   * a key typed as `hp~1max` would be STORED under `hp~1max` but READ BACK as `hp/max`, silently
   * addressing a different tree node than the one displayed. Refused, never escaped: this editor
   * refuses both metacharacters rather than escaping either, so "what happens to a pointer
   * metacharacter" has one answer regardless of which one is typed.
   * @param raw - The candidate key, as typed.
   * @returns The trimmed key, or `null` when invalid.
   * @example validKey("speed"); // "speed"
   */
  function validKey(raw: string): string | null {
    const key = raw.trim();
    if (key === "" || key.includes("/") || key.includes("~")) return null;
    return key;
  }

  const entries = $derived.by((): [string, unknown][] => {
    if (Array.isArray(root)) return root.map((v, i) => [String(i), v]);
    if (root !== null && typeof root === "object") return Object.entries(root as Record<string, unknown>);
    return [];
  });

  /**
   * Classify `v` for rendering: which input control (or recursive editor) a tree node gets.
   * `undefined` collapses to the same "null" kind as a real null: JSON never produces
   * `undefined`, so this branch is defensive-only, but without it a stray undefined would
   * fall through to "string" and render as an uneditable empty text input.
   * @param v - The value to classify.
   * @returns The rendering kind for `v`.
   * @example kindOf(42); // "number"
   */
  function kindOf(v: unknown): "string" | "number" | "boolean" | "object" | "array" | "null" {
    if (v === null || typeof v === "undefined") return "null";
    if (Array.isArray(v)) return "array";
    const tp = typeof v;
    if (tp === "number") return "number";
    if (tp === "boolean") return "boolean";
    if (tp === "object") return "object";
    return "string";
  }

  /**
   * Dispatch a leaf-value edit at `basePath + "/" + key`, reading the REAL current value
   * as the OCC pre-image (see the component-level invariant above).
   * @param key - The child key or array index within `root` being edited.
   * @param value - The new leaf value.
   * @example editLeaf("hp", 12);
   */
  function editLeaf(key: string, value: unknown): void {
    const path = `${basePath}/${key}`;
    setField(ctx, doc.id, path, getPointer(doc, path), value);
  }

    /**
   * Save a typed number to a leaf of the document it was typed for. A leaf or document removed
   * meanwhile takes no write.
   * @param id The document the text was typed for.
   * @param key The child key or array index within `root`.
   * @param typed The number field's text.
   * @example editNumber("actor-1", "hp", "12");
   */
  function editNumber(id: string, key: string, typed: string): void {
    const current = id === doc.id ? doc : ctx.documents.get(id);
    if (!current) return;
    const path = `${basePath}/${key}`;
    const old = getPointer(current, path);
    if (old === undefined) return;
    setField(ctx, id, path, old, Number(typed));
  }

  /**
   * Add a new object field under the author-supplied key held in `draftKey`, seeded from the
   * author-supplied initial value held in `draftValue` ({@link seedValue}). Array grow is not
   * supported here (`set_pointer` cannot extend arrays — the sheet writes the WHOLE array to
   * grow it, see {@link addArrayItem}). Refuses (surfacing `addError`, dispatching nothing) an
   * invalid key ({@link validKey}) or one already present in `root` — a collision is never
   * silently merged into the existing field.
   * @example addField();
   */
  function addField(): void {
    const existing = root !== null && typeof root === "object" && !Array.isArray(root) ? (root as Record<string, unknown>) : {};
    const key = validKey(draftKey);
    if (key === null) {
      addError = t("sheets.tree.keyInvalid");
      return;
    }
    if (key in existing) {
      addError = t("sheets.tree.keyTaken");
      return;
    }
    addError = null;
    const seed = seedValue(draftValue);
    draftKey = "";
    draftValue = "";
    editLeaf(key, seed);
  }

  /**
   * Renames an existing object key in place, preserving its value (including any nested
   * subtree) under the new key at the same parent. Dispatched as ONE atomic Update carrying
   * both the removing and the inserting `FieldChange` — either both apply or neither does, so
   * the field is never observably absent from both keys at once. The insert's OCC pre-image
   * is the wire `null` a genuinely-absent key reads as: a same-batch collision (the new key
   * created concurrently) fails that pre-image check and the whole rename is rejected and
   * rolled back, never silently merged into whatever now occupies the new key. A same-render
   * collision against the CURRENTLY known `root` is refused up front instead, surfacing
   * `renameErrors` and dispatching nothing.
   * @param oldKey - The key being renamed.
   * @param raw - The new key, as typed.
   * @example renameKey("hp", "speed");
   */
  function renameKey(oldKey: string, raw: string): void {
    const newKey = validKey(raw);
    if (newKey === null) {
      renameErrors[oldKey] = t("sheets.tree.keyInvalid");
      return;
    }
    if (newKey === oldKey) {
      renameErrors[oldKey] = null;
      return;
    }
    const existing = root as Record<string, unknown>;
    if (newKey in existing) {
      renameErrors[oldKey] = t("sheets.tree.keyTaken");
      return;
    }
    renameErrors[oldKey] = null;
    const oldPath = `${basePath}/${oldKey}`;
    const newPath = `${basePath}/${newKey}`;
    const value = existing[oldKey];
    setFields(ctx, doc.id, [
      { path: oldPath, old: getPointer(doc, oldPath), remove: true },
      { path: newPath, old: null, value },
    ]);
  }

  /**
   * Remove `key` from `root`. Array-element removal stays whole-array replacement (neither
   * `set_pointer` nor `remove_pointer` can resize an array), rewriting the WHOLE array via
   * `setField`. Object-key removal is a narrow-OCC leaf remove (server `remove_pointer`):
   * only THIS key's pre-image is checked, so a concurrent edit to a sibling key does not
   * spuriously conflict as whole-container replacement would.
   * @param key - The child key (object) or index (array) to remove.
   * @example removeField("hp");
   */
  function removeField(key: string): void {
    if (Array.isArray(root)) {
      const next = (root as unknown[]).filter((_, i) => i !== Number(key));
      setField(ctx, doc.id, basePath, getPointer(doc, basePath), next);
    } else if (root !== null && typeof root === "object") {
      const path = `${basePath}/${key}`;
      unsetField(ctx, doc.id, path, getPointer(doc, path));
    }
  }

  /**
   * Append one element to the array at `root`, seeded matching the LAST existing element's
   * kind (an empty array defaults to string). `system` is opaque JSON with no schema layer
   * downstream to catch a heterogeneous array, so an always-string seed would permanently
   * type-pollute e.g. a `number[]` with a stray `""` that has no UI path back to a numeric
   * type. Rewrites the WHOLE array via `setField` (arrays cannot grow via `set_pointer`).
   * @example addArrayItem();
   */
  function addArrayItem(): void {
    const arr = root as unknown[];
    const lastKind = arr.length > 0 ? kindOf(arr[arr.length - 1]) : "string";
    const seed: unknown =
      lastKind === "number" ? 0 : lastKind === "boolean" ? false : lastKind === "array" ? [] : lastKind === "object" ? {} : "";
    const next = [...arr, seed];
    setField(ctx, doc.id, basePath, getPointer(doc, basePath), next);
  }
</script>

<ul class="tree">
  {#each entries as [key, value] (key)}
    <li class="node">
      {#if !readOnly && !Array.isArray(root)}
        <input class="key" aria-label={t("sheets.tree.renameKey", { key })} value={key}
          onchange={(e) => renameKey(key, (e.currentTarget as HTMLInputElement).value)} />
        {#if renameErrors[key]}<p class="error">{renameErrors[key]}</p>{/if}
      {:else}
        <span class="key">{key}</span>
      {/if}
      {#if kindOf(value) === "string" && wrapText}
        <span class="text">{value}</span>
      {:else if kindOf(value) === "string"}
        <input aria-label={key} value={value as string} disabled={readOnly}
          onchange={(e) => editLeaf(key, (e.currentTarget as HTMLInputElement).value)} />
      {:else if kindOf(value) === "number"}
        <input type="number" aria-label={key} disabled={readOnly}
          use:saveOnLeave={{ target: doc.id, value: String(value), save: (id, typed) => editNumber(id, key, typed) }} />
      {:else if kindOf(value) === "boolean"}
        <input type="checkbox" aria-label={key} checked={value as boolean} disabled={readOnly}
          onchange={(e) => editLeaf(key, (e.currentTarget as HTMLInputElement).checked)} />
      {:else if kindOf(value) === "null"}
        <span class="null">{t("sheets.tree.null")}</span>
      {:else}
        <!-- object / array: recurse; the child edits against doc.id at the deeper path -->
        <Self {doc} basePath={`${basePath}/${key}`} root={value} {readOnly} {wrapText} />
      {/if}
      {#if !readOnly}
        <button type="button" class="remove" aria-label={t("sheets.tree.remove")} onclick={() => removeField(key)}>×</button>
      {/if}
    </li>
  {/each}
  {#if !readOnly}
    <li class="add">
      {#if Array.isArray(root)}
        <button type="button" onclick={addArrayItem}>{t("sheets.tree.addItem")}</button>
      {:else}
        <input aria-label={t("sheets.tree.newFieldKey")} value={draftKey}
          onchange={(e) => (draftKey = (e.currentTarget as HTMLInputElement).value)} />
        <input aria-label={t("sheets.tree.newFieldValue")} value={draftValue}
          onchange={(e) => (draftValue = (e.currentTarget as HTMLInputElement).value)} />
        <button type="button" onclick={addField}>{t("sheets.tree.addField")}</button>
        {#if addError}<p class="error">{addError}</p>{/if}
      {/if}
    </li>
  {/if}
</ul>

<style lang="scss">
  .tree { list-style: none; margin: 0; padding-left: var(--space-2); display: flex; flex-direction: column; gap: var(--gap-row); }
  .node { display: flex; align-items: center; gap: var(--gap-group); flex-wrap: wrap; }
  .key { font-family: var(--font-mono); opacity: 0.8; }
  input.key { max-width: 12ch; }
  .text { min-width: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .null { opacity: 0.6; font-style: italic; }
  .error { color: var(--danger); width: 100%; margin: 0; }
  input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .remove { min-width: 24px; min-height: 24px; border-radius: var(--radius-1); }
  @media (pointer: coarse) { .remove, .add button { min-height: 44px; min-width: 44px; } }
  .node input:where(:not([type="checkbox"], [type="radio"])) {
    @media (pointer: coarse) {
      min-height: var(--input-height-coarse);
    }
  }
</style>