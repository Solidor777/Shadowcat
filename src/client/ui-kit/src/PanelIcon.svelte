<script lang="ts">
  // Draws a panel's `PanelMeta.icon`: the curated svg when the string names an `ICONS` entry, else
  // the string as text. The svg comes only from `ICONS` (static package files), never from `icon`.
  import Icon from "./Icon.svelte";
  import { resolvePanelIcon } from "./panelIcon";

  let {
    icon,
  }: {
    /** The `PanelMeta.icon` value: a name in `ICONS`, or any text such as an emoji. */
    icon: string;
  } = $props();

  const view = $derived(resolvePanelIcon(icon));
</script>

{#if "svg" in view}<Icon svg={view.svg} />{:else}{view.text}{/if}
