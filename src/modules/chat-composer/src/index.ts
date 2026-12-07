import { SETTINGS_SECTION_CONTRACT, TOUR_CONTRACT, type Module } from "@shadowcat/core";
import { registerSetting } from "@shadowcat/module-settings";
import Composer from "./Composer.svelte";
import { diceTour } from "./tour";
import { emoteOverTokenPreference } from "./emotePreference.svelte";
import { LAYOUT_CHOICES, type LayoutChoice } from "@shadowcat/ui-kit";
import { COMPOSER_LAYOUT_LABEL_KEYS, composerLayoutPreference } from "./layout.svelte";

export { EMOTE_OVER_TOKEN_STORAGE_KEY, EmoteOverTokenPreference } from "./emotePreference.svelte";
export { COMPOSER_HORIZONTAL_MIN_PX, COMPOSER_LAYOUT_LABEL_KEYS, COMPOSER_LAYOUT_STORAGE_KEY, ComposerLayoutPreference, resolveComposerLayout } from "./layout.svelte";

/** Default composer for the singleton chat.composer surface: an auto-growing
 * textarea that sends via ctx.chat.send. Fills chat's declared singleton slot;
 * a game-system module may provide its own composer instead. */
export const chatComposer: Module = {
  manifest: {
    id: "chat-composer",
    version: "0.1.0",
    dependencies: {},
    requires: ["shadowcat.surface:chat.composer", SETTINGS_SECTION_CONTRACT],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({ id: "chat-composer:main", contract: "shadowcat.surface:chat.composer", component: Composer });
    ctx.contributions.contribute({ id: "chat-composer:tour", contract: TOUR_CONTRACT, component: null, tour: diceTour });
    registerSetting(ctx, {
      id: "chat-composer.layout",
      labelKey: "chatComposer.layout",
      category: "appearance",
      field: {
        kind: "select",
        get: () => composerLayoutPreference.value,
        set: (value) => composerLayoutPreference.set(value as LayoutChoice),
        default: "auto",
        options: LAYOUT_CHOICES.map((value) => ({ value, labelKey: COMPOSER_LAYOUT_LABEL_KEYS[value] })),
      },
    });
    registerSetting(ctx, {
      id: "chat-composer.emoteOverToken",
      labelKey: "chatComposer.emoteOverToken",
      category: "appearance",
      field: { kind: "toggle", get: () => emoteOverTokenPreference.enabled, set: (value) => emoteOverTokenPreference.set(value), default: true },
    });
  },
};
