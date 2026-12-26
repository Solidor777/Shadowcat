<script lang="ts">
  import { onMount } from "svelte";
  import { getAppContext } from "@shadowcat/ui-kit";
  import type { TourController } from "./controller.svelte";
  import { appEnvironment } from "./environment";
  import { replayableTours, replayTour } from "./replay";
  import TourHint from "./TourHint.svelte";
  import TourOffer from "./TourOffer.svelte";
  import TourOverlay from "./TourOverlay.svelte";

  let {
    controller,
  }: {
    /** The session's tour controller. */
    controller: TourController;
  } = $props();

  const ctx = getAppContext();

  // Tells the rest of the app whether the tour engine holds the screen, so the invite card waits.
  $effect(() => ctx.tours.report(controller.busy()));
  $effect(() =>
    ctx.tours.bind({
      list: () => replayableTours(ctx).map(({ id, labelKey }) => ({ id, labelKey })),
      replay: (id) => {
        const tour = replayableTours(ctx).find((t) => t.id === id);
        return tour !== undefined && replayTour(ctx, controller, tour);
      },
    }),
  );

  // The offer is decided once the surfaces are mounted (so step targets exist) and again whenever
  // a module contributes or removes a tour; the controller makes at most one offer per session.
  onMount(() => {
    const detach = controller.attach(appEnvironment(ctx, document));
    void controller.evaluate();
    const unsubscribe = ctx.contributions.subscribe(() => void controller.evaluate());
    return () => {
      unsubscribe();
      detach();
      ctx.tours.report(false);
    };
  });
</script>

{#if controller.offer !== null}
  <TourOffer {controller} />
{/if}
{#if controller.howTo}
  <TourHint {controller} />
{/if}
{#if controller.active !== null}
  <TourOverlay {controller} />
{/if}
