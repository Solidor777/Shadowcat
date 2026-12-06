import type { TourMeta } from "@shadowcat/core";

/** The chat panel's guided tour. On a phone the panel and message-list steps put their card at the bottom edge (the
 * `compact` placement), where it covers none of the message list and the least of the panel. Its targets are the `data-tour` anchors `ChatPanel` sets on its
 * own root, channel strip and message list; a step whose anchor is not mounted is skipped. Replaying it opens `chat:panel` first: its anchors are inside the chat panel. */
export const chatTour: TourMeta = {
  id: "chat.intro",
  labelKey: "chat.tour.name",
  version: 1,
  audience: "any",
  scope: "global",
  panel: "chat:panel",
  trigger: "first-use",
  steps: [
    { target: "chat.panel", titleKey: "chat.tour.panel.title", bodyKey: "chat.tour.panel.body", placement: { spot: "middle-left", compact: { screen: "bottom-middle" } } },
    { target: "chat.channels", titleKey: "chat.tour.channels.title", bodyKey: "chat.tour.channels.body", placement: { spot: "bottom-middle" } },
    { target: "chat.messages", titleKey: "chat.tour.messages.title", bodyKey: "chat.tour.messages.body", placement: { spot: "middle-left", compact: { screen: "bottom-middle" } } },
  ],
};
