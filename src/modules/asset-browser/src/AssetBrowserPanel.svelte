<script lang="ts">
  // The GM panel wrapper the contribution registers; the shared AssetBrowser
  // body also serves the pick-mode overlay.
  import AssetBrowser from "./AssetBrowser.svelte";
</script>

<div class="asset-browser-panel">
  <AssetBrowser mode="manage" />
</div>

<style lang="scss">
  // The browser fills the panel slot exactly, so the slot never scrolls for it: the pinned toolbar
  // stays put and the browser's own body scrolls.
  .asset-browser-panel {
    height: 100%;
    min-height: 0;
  }
</style>
