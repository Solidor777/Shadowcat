<script lang="ts">
  let {
    shown,
    label,
  }: {
    /** Whether the note currently reads "Saved"; when `false` the region stays in the DOM and empty. */
    shown: boolean;
    /** The translated "Saved" text. */
    label: string;
  } = $props();
</script>

<!-- The live region stays in the DOM so a screen reader announces the text when it appears. -->
<span class="sc-saved-note" role="status">{shown ? label : ""}</span>

<style lang="scss">
  .sc-saved-note {
    color: var(--success);
  }
</style>
