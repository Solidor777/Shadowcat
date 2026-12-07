<script lang="ts">
  // One inline SVG icon from a raw SVG string. The string is inserted as markup, so it MUST come
  // only from a static import of a package file (see `ICONS`) or a mod's own bundled file, never
  // from user content, chat, document fields or any other runtime input.

  let {
    svg,
    label,
    size = "1em",
  }: {
    /** The raw SVG markup, from a static `?raw` import of a bundled file; never user content. */
    svg: string;
    /** The accessible name. With a label the icon is `role="img"` named by it; without one it is
     * decorative and hidden from assistive technology (the surrounding control carries the name). */
    label?: string;
    /** Any CSS length for both width and height; `1em` follows the surrounding font size. */
    size?: string;
  } = $props();
</script>

<span
  class="icon"
  style:width={size}
  style:height={size}
  role={label ? "img" : undefined}
  aria-label={label}
  aria-hidden={label ? undefined : "true"}
>{@html svg}</span>

<style lang="scss">
  .icon {
    display: inline-flex;
    flex: none;
    align-items: center;
    justify-content: center;
    vertical-align: middle;
    /* The SVG carries no width or height of its own; it fills this box and takes the text colour. */
    color: inherit;
    line-height: 0;
  }
  .icon :global(svg) {
    width: 100%;
    height: 100%;
    fill: currentColor;
  }
</style>
