<script lang="ts">
  import { basePath } from "@shadowcat/core";
  import { t } from "@shadowcat/ui-kit";

  // EntryBrand: the product mark, the product name and the tagline shown above every entry view.
  // The mark's alt is empty because the product name is printed as text beside it.
  const markSrc = `${basePath()}/icon-192.png`;
</script>

<header class="brand">
  <div class="brand-lockup">
    <img class="brand-mark" src={markSrc} width="64" height="64" alt="" />
    <strong class="brand-name">{t("app.name")}</strong>
  </div>
  <p class="brand-tagline">{t("app.tagline")}</p>
</header>

<style lang="scss">
  .brand {
    display: grid;
    justify-items: center;
    gap: var(--gap-group);
  }
  .brand-lockup {
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .brand-mark {
    width: 64px;
    height: 64px;
  }
  .brand-name {
    font-family: var(--font-display);
    font-size: var(--font-size-figure);
  }
  .brand-tagline {
    margin: 0;
    color: var(--text-muted);
    font-size: var(--font-size-sm);
    text-align: center;
  }
</style>
