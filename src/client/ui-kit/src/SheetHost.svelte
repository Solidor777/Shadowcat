<script lang="ts">
  // Generic wrapper the sheets controller mounts around EVERY module sheet: renders the
  // host-owned template chrome above the picked sheet body, so any doc_type gets template
  // controls without opting in. `inner` is the picked sheet component; props are forwarded.
  import type { Component } from "svelte";
  import { scrollFade } from "./scrollFade";
  import TemplateControls from "./TemplateControls.svelte";

  let { docId, systemPrefix, close, inner }: {
    /** The write-target document id, forwarded to `TemplateControls` and `inner`. */
    docId: string;
    /** The write-target's system-body prefix, forwarded to `inner`. */
    systemPrefix: string;
    /** Closes this sheet's panel; forwarded to `inner` for a sheet that needs to close itself
     * (the panel frame carries the close control every sheet shares). */
    close: () => void;
    /** The doc_type-picked sheet component this host wraps with template chrome. */
    inner: Component<Record<string, unknown>>;
  } = $props();

  const Inner = $derived(inner);
</script>

<div class="sheet-host">
  <TemplateControls {docId} />
  <div class="sheet-body" use:scrollFade>
    <Inner {docId} {systemPrefix} {close} />
  </div>
</div>

<style lang="scss">
  .sheet-host { display: flex; flex-direction: column; height: 100%; }
  .sheet-body { flex: 1; min-height: 0; overflow: auto; }
  // Scroll cue for a sheet that renders ONE root element that is its own scroll container: the root's
  // background carries a fade along its bottom edge. The cover layer (`local`) scrolls with the content
  // and paints over the fade once the content's end is on screen, so the fade shows only while more is
  // below. `:only-child` keeps a sheet with several top-level elements untouched (there `.sheet-body`
  // is the scroller and no child scrolls). Only the image longhands are set, so the root's own
  // `background-color` survives.
  // Implicit coupling: the cover layer colour is `--surface-base`, the floating window background
  // (panels.scss maps `--dv-group-view-background-color` to it); a window background change needs
  // the same change here or a strip of the old colour shows below the content's end.
  .sheet-body > :global(:only-child) {
    background-image:
      linear-gradient(var(--surface-base), var(--surface-base)),
      linear-gradient(transparent, color-mix(in srgb, var(--text-muted) 35%, transparent));
    background-size: 100% var(--space-4), 100% var(--space-4);
    background-position: center bottom, center bottom;
    background-repeat: no-repeat, no-repeat;
    background-attachment: local, scroll;
  }
</style>
