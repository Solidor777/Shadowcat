<script lang="ts">
  import { basePath } from "@shadowcat/core";
  import { t } from "@shadowcat/ui-kit";

  // EntryBrand: the product mark and tagline shown above every entry view.
  // The mark's alt is empty because each entry view prints the product name as text beside it.
  const markSrc = `${basePath()}/icon-192.png`;
</script>

<header class="brand">
  <img class="brand-mark" src={markSrc} width="64" height="64" alt="" />
  <p class="brand-tagline">{t("app.tagline")}</p>
</header>

<style lang="scss">
  .brand {
    display: grid;
    justify-items: center;
    gap: var(--gap-group);
  }
  .brand-mark {
    width: 64px;
    height: 64px;
  }
  .brand-tagline {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-sm);
    text-align: center;
  }
</style>
