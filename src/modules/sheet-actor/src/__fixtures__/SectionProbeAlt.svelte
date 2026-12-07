<script lang="ts">
  // Test fixture: an actor-sheet section that echoes the props the sheet hands it, prefixed so a test tells it from `SectionProbe`.
  let { docId, systemPrefix }: {
    /** The document the sheet edits. */
    docId: string;
    /** The sheet's write root for the opaque `system` tree. */
    systemPrefix: string;
  } = $props();
</script>

<p data-testid="section-probe">alt:{docId}|{systemPrefix}</p>
