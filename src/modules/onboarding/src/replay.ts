import { flushSync } from "svelte";
import type { TourMeta } from "@shadowcat/core";
import type { AppContext } from "@shadowcat/ui-kit";
import type { TourController } from "./controller.svelte";
import { matchesAudience } from "./eligibility";
import { registeredTours, viewerOf } from "./environment";

/** The tours the person at this tab may replay.
 * @param ctx The app context.
 * @returns The registered tours whose audience they are.
 * @example
 * ```ts
 * import type { AppContext } from "@shadowcat/ui-kit";
 * import { replayableTours } from "./replay";
 *
 * declare const ctx: AppContext;
 * const names = replayableTours(ctx).map((tour) => ctx.t(tour.labelKey));
 * ```
 */
export function replayableTours(ctx: AppContext): TourMeta[] {
  const viewer = viewerOf(ctx);
  return registeredTours(ctx.contributions).filter((tour) => matchesAudience(tour.audience, viewer));
}

/** Opens the tour's panel when it names one, then starts it. The Replay buttons and an agent's
 * tool call both come through here.
 * @param ctx The app context.
 * @param controller The session's tour controller.
 * @param tour The tour to replay.
 * @returns `false` when none of its steps is on screen.
 * @example
 * ```ts
 * import type { TourMeta } from "@shadowcat/core";
 * import type { AppContext } from "@shadowcat/ui-kit";
 * import type { TourController } from "./controller.svelte";
 * import { replayTour } from "./replay";
 *
 * declare const ctx: AppContext;
 * declare const controller: TourController;
 * declare const tour: TourMeta;
 * if (!replayTour(ctx, controller, tour)) ctx.notify(ctx.t("onboarding.replay.unavailable"), "info");
 * ```
 */
export function replayTour(ctx: AppContext, controller: TourController, tour: TourMeta): boolean {
  if (tour.panel) {
    ctx.panels.open(tour.panel);
    flushSync();
  }
  return controller.start(tour);
}
