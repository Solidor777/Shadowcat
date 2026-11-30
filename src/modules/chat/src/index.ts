import { PANEL_CONTRACT, TOUR_CONTRACT, type Module } from "@shadowcat/core";
import ChatPanel from "./ChatPanel.svelte";
import { chatTour } from "./tour";
import { chatUnreadBadge } from "./unreadBadge";

/** Chat panel host: contributes the default (order 0, docked right) panel and declares the
 * two singleton surfaces a composer/card module fills (chat.composer, chat.message).
 * Renders gracefully with neither filled — an empty registry read yields nothing in
 * those slots — so this module lands independently of the modules that fill them. */
export const chat: Module = {
  manifest: {
    id: "chat",
    version: "0.1.0",
    dependencies: {},
    requires: [PANEL_CONTRACT],
    provides: [
      { contract: "shadowcat.surface:chat.composer", cardinality: "singleton" },
      { contract: "shadowcat.surface:chat.message", cardinality: "singleton" },
    ],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "chat:panel",
      contract: PANEL_CONTRACT,
      order: 0,
      component: ChatPanel,
      panel: { icon: "chat", labelKey: "chat.tab", group: "play", defaultPlacement: { kind: "docked", zone: "right" }, badge: chatUnreadBadge },
    });
    ctx.contributions.contribute({ id: "chat:tour", contract: TOUR_CONTRACT, component: null, tour: chatTour });
  },
};
