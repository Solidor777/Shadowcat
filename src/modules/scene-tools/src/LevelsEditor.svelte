<script lang="ts">
  import { getAppContext, saveOnLeave } from "@shadowcat/ui-kit";
  import { randomUuid, type SceneLevel } from "@shadowcat/core";

  const ctx = getAppContext();
  const t = ctx.t;

  let {
    target,
    levels,
    onCommit,
  }: {
    /** The id of the scene whose floors these are. */
    target: string;
    /** The scene's currently-authored floors. */
    levels: SceneLevel[];
    /** Called on any add/remove/edit with the edited scene and a change to apply to its stored
     * floors. A typed field may be saved after another scene is shown, so the scene is named. */
    onCommit: (scene: string, change: (now: SceneLevel[]) => SceneLevel[]) => void;
  } = $props();

  /**
   * Appends a new level row with a generated id and a default 10-unit band stacked directly
   * above every existing level's `top` (`[0, 10)` when there are none yet). A fixed `[0, 10)`
   * default for every row would collide with an already-authored level's identical default band,
   * and the server's `SceneEngine::validate` rejects overlapping bands outright — stacking keeps
   * every freshly-added row valid without requiring the author to immediately re-edit it.
   * @returns Nothing; calls `onCommit` as a side effect.
   * @example
   * ```
   * // private helper; not part of the public API — invoked from the "add" button
   * addLevel();
   * ```
   */
  function addLevel(): void {
    onCommit(target, (now) => {
      const bottom = now.reduce((max, l) => Math.max(max, l.top), 0);
      return [...now, { id: randomUuid(), name: "", bottom, top: bottom + 10, background: null }];
    });
  }

  /**
   * Removes one level row by id.
   * @param id The level id to remove.
   * @returns Nothing; calls `onCommit` as a side effect.
   * @example
   * ```
   * declare const id: string;
   * // private helper; not part of the public API — invoked from a row's "remove" button
   * removeLevel(id);
   * ```
   */
  function removeLevel(id: string): void {
    onCommit(target, (now) => now.filter((l) => l.id !== id));
  }

  /**
   * Edits one field of one level row by id.
   * @param scene The scene the level belongs to.
   * @param id The level id to edit.
   * @param field The field to overwrite.
   * @param value The new value.
   * @returns Nothing; calls `onCommit` as a side effect.
   * @example
   * ```
   * declare const id: string;
   * // private helper; not part of the public API — invoked from a row's controls
   * editLevel("scene-1", id, "name", "Upper Floor");
   * ```
   */
  function editLevel<K extends keyof SceneLevel>(scene: string, id: string, field: K, value: SceneLevel[K]): void {
    onCommit(scene, (now) => now.map((l) => (l.id === id ? { ...l, [field]: value } : l)));
  }

  /**
   * The save callback of one row's text or number field. The level id is taken now, so a save
   * that runs while the row is being removed still names its own level.
   * @param id The row's level id.
   * @param field Which field the input edits.
   * @returns The callback `saveOnLeave` calls.
   * @example
   * ```
   * declare const id: string;
   * // private helper; not part of the public API
   * saves(id, "name")("scene-1", "Upper Floor");
   * ```
   */
  function saves(id: string, field: "name" | "bottom" | "top"): (scene: string, typed: string) => void {
    return (scene, typed) => editLevel(scene, id, field, field === "name" ? typed : Number(typed));
  }

  /**
   * Opens the asset picker for a level's background, writing the picked asset id to the scene
   * that was shown when the picker opened.
   * @param id The level id being edited.
   * @returns Nothing; calls `onCommit` as a side effect once the picker resolves.
   * @example
   * ```
   * declare const id: string;
   * // private helper; not part of the public API — invoked from a row's background button
   * pickBackground(id);
   * ```
   */
  function pickBackground(id: string): void {
    const scene = target;
    void ctx.pickAsset({ kind: "image" }).then((assetId) => {
      if (assetId === null) return;
      editLevel(scene, id, "background", assetId);
    });
  }
</script>

<section class="levels-editor" data-testid="levels-editor" aria-label={t("levels.editorTitle")}>
  {#each levels as level, index (level.id)}
    <div class="level-row" data-testid="level-row" data-level-id={level.id}>
      <input
        class="level-field"
        type="text"
        data-testid="level-name"
        aria-label={t("levels.name")}
        placeholder={t("levels.fallbackName", { n: index + 1 })}
        use:saveOnLeave={{ target, value: level.name, save: saves(level.id, "name") }}
      />
      <input
        class="level-field"
        type="number"
        data-testid="level-bottom"
        aria-label={t("levels.bottom")}
        aria-invalid={level.bottom >= level.top}
        use:saveOnLeave={{ target, value: String(level.bottom), save: saves(level.id, "bottom") }}
      />
      <input
        class="level-field"
        type="number"
        data-testid="level-top"
        aria-label={t("levels.top")}
        aria-invalid={level.bottom >= level.top}
        use:saveOnLeave={{ target, value: String(level.top), save: saves(level.id, "top") }}
      />
      <button type="button" data-testid="level-background" onclick={() => pickBackground(level.id)}>
        {t("levels.background")}
      </button>
      {#if level.background}
        <button
          type="button"
          data-testid="level-background-clear"
          onclick={() => editLevel(target, level.id, "background", null)}
        >
          {t("levels.backgroundClear")}
        </button>
      {/if}
      <button type="button" data-testid="level-remove" onclick={() => removeLevel(level.id)}>
        {t("levels.removeLevel")}
      </button>
      {#if level.bottom >= level.top}
        <span class="level-invalid" data-testid="level-invalid" role="alert">
          {t("levels.invalidBand")}
        </span>
      {/if}
    </div>
  {/each}
  <button type="button" data-testid="level-add" onclick={addLevel}>{t("levels.addLevel")}</button>
</section>

<style lang="scss">
  .levels-editor {
    display: flex;
    flex-direction: column;
    gap: var(--gap-row);
  }
  .levels-editor {
    min-width: 0;
  }
  /* The row wraps instead of overflowing a narrow panel; the fields share the width and may
   * shrink below their intrinsic size (min-width: 0), the buttons keep theirs. */
  .level-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--gap-group);
  }
  .level-field {
    min-width: 0;
    box-sizing: border-box;
  }
  .level-row input[type="text"] {
    flex: 1 1 8rem;
  }
  .level-row input[type="number"] {
    flex: 1 1 4rem;
  }
  .level-row input:where(:not([type="checkbox"], [type="radio"])),
  .level-row button,
  .levels-editor > button {
    min-height: var(--input-height-coarse);
  }
  .level-row button,
  .levels-editor > button {
    padding: var(--space-1) var(--space-2);
  }
  .level-invalid {
    color: var(--danger);
  }
</style>
