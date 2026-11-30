<script lang="ts">
  /** The props of the stub inspector section. */
  interface Props {
    /** The selected object's document id. */
    id: string;
  }
  const { id }: Props = $props();
</script>

<span data-testid="stub-section">{id}</span>
