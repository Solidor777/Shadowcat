<script lang="ts">
  // The GM panel wrapper the contribution registers; the shared AssetBrowser
  // body also serves the pick-mode overlay.
  import AssetBrowser from "./AssetBrowser.svelte";
</script>

<div class="asset-browser-panel">
  <AssetBrowser mode="manage" />
</div>

<style lang="scss">
  // The panel's slot scrolls when the browser does not fit, so the browser keeps a floor tall
  // enough for its filter bar, upload row and a usable listing instead of squeezing the listing
  // to nothing in a short dock group.
  .asset-browser-panel {
    height: 100%;
    min-height: 24rem;
  }
</style>
