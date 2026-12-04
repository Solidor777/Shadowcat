<script lang="ts">
  import { getContext, setContext, type Snippet } from "svelte";
  import { SETTINGS_CHANGE_KEY, SETTINGS_SAVED_KEY, type SettingsSaved } from "./settingsCategories";

  let {
    children,
  }: {
    /** The controls whose changes apply at once. */
    children: Snippet;
  } = $props();

  // Present only inside a `SettingsLayout`; elsewhere a change marks nothing.
  const saved = getContext<SettingsSaved | undefined>(SETTINGS_SAVED_KEY);

  /**
   * Tells the layout a setting changed and was applied.
   * @example
   * ```
   * // private function; not part of the public API — bound to the scope's change handler
   * markChanged();
   * ```
   */
  function markChanged(): void {
    saved?.mark();
  }
  // A `Select` is not a native control and raises no change event, so it calls this through context.
  setContext<() => void>(SETTINGS_CHANGE_KEY, markChanged);
</script>

<!-- A native change event (checkbox, radio, text, range) bubbles here once the control's own handler ran. -->
<div class="sc-settings-change-scope" onchange={markChanged}>{@render children()}</div>

<style lang="scss">
  // The wrapper adds no box: its children lay out as if they were the scope's parent's children.
  .sc-settings-change-scope {
    display: contents;
  }
</style>
