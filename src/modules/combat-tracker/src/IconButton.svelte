<script lang="ts">
  import { Icon, longPressLabel } from "@shadowcat/ui-kit";

  /** IconButton props. */
  interface Props {
    /** The raw SVG markup of the icon (an `ICONS` entry). */
    svg: string;
    /** The translated name: the accessible name, the hover title and the long-press bubble. */
    label: string;
    /** Called on activation. */
    onclick: () => void;
    /** Disables the button. */
    disabled?: boolean;
    /** Marks the button as the one primary action. */
    primary?: boolean;
    /** Marks the button destructive. */
    danger?: boolean;
    /** The `data-testid` attribute. */
    testid?: string;
  }
  const { svg, label, onclick, disabled = false, primary = false, danger = false, testid }: Props = $props();
</script>

<button
  type="button"
  class="icon-button"
  class:btn-primary={primary}
  class:btn-danger={danger}
  aria-label={label}
  title={label}
  data-testid={testid}
  {disabled}
  {onclick}
  use:longPressLabel={{ label }}
>
  <Icon {svg} />
</button>

<style lang="scss">
  // A 44px square tap area on every pointer: the icon is the only content, so the box is the target.
  .icon-button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: var(--input-height-coarse);
    min-height: var(--input-height-coarse);
  }
</style>
