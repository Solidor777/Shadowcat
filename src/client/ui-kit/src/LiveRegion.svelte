<script lang="ts">
  // The element exists from mount with no text; the text is written after mount so assistive
  // technology, which only announces changes to an existing live region, reads it.

  let {
    message,
    politeness = "polite",
  }: {
    /** The text to announce; each change is announced. */
    message: string;
    /** `polite` waits for speech to finish; `assertive` interrupts it. */
    politeness?: "polite" | "assertive";
  } = $props();

  /** The live region element, written through `textContent` rather than a template binding. */
  let region: HTMLElement | undefined = $state();

  $effect(() => {
    if (region) region.textContent = message;
  });
</script>

<div bind:this={region} class="sc-live-region" aria-live={politeness} role={politeness === "assertive" ? "alert" : "status"}></div>

<style lang="scss">
  .sc-live-region {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
    border: 0;
  }
</style>
