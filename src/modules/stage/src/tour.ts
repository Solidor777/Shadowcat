import type { TourMeta } from "@shadowcat/core";

/** The stage's guided tour. On a phone the first step's card sits at the bottom edge (the `compact` placement): its target is
 * the whole stage, so no placement clears it, and the bottom edge covers the least. Its targets are the `data-tour` anchors `Stage` sets on its host and
 * on the GM-only vision picker; the invite step targets the topbar's GM-only invite button. Both
 * GM-only steps are skipped for a player, whose stage and topbar do not mount those anchors. */
export const stageTour: TourMeta = {
  id: "stage.intro",
  labelKey: "stage.tour.name",
  version: 1,
  audience: "any",
  scope: "global",
  trigger: "first-use",
  steps: [
    { target: "stage.canvas", titleKey: "stage.tour.canvas.title", bodyKey: "stage.tour.canvas.body", placement: { screen: "centre", compact: { screen: "bottom-middle" } } },
    { target: "stage.gm-view", titleKey: "stage.tour.gmView.title", bodyKey: "stage.tour.gmView.body", placement: { spot: "bottom-middle" } },
    { target: "topbar.invite", titleKey: "stage.tour.invite.title", bodyKey: "stage.tour.invite.body", placement: { spot: "bottom-middle" } },
  ],
};
