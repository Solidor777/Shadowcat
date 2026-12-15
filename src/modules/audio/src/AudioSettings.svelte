<script lang="ts">
  import { MAX_RECENT_SIZE } from "@shadowcat/core";
  import { getAppContext } from "@shadowcat/ui-kit";

  const { t, audio } = getAppContext();
</script>

<label class="recent-size">
  {t("audio.recentSize")}
  <input
    type="number"
    min="0"
    max={MAX_RECENT_SIZE}
    step="1"
    data-testid="audio-recent-size"
    value={audio.recentSize}
    onchange={(e) => audio.setRecentSize(Number(e.currentTarget.value))}
  />
</label>

<style lang="scss">
  .recent-size {
    display: flex;
    align-items: center;
    gap: var(--gap-group);
  }
</style>
