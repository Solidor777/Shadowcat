import type { KeybindingOptions, Module } from "@shadowcat/core";
import TopBar from "./TopBar.svelte";

/** Slice-key prefix for the per-world "Invite your players" prompt dismissal; one flat key per
 * world so two sessions dismissing in different worlds never overwrite each other. */
const PROMPT_DISMISSED_PREFIX = "invitePromptDismissed:";

/** Top bar panel. Requires core-ui's topbar region; contributes TopBar into it. */
export const topBar: Module = {
  manifest: {
    id: "topbar",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: ["shadowcat.surface:topbar"],
    provides: [],
  },
  register(ctx) {
    ctx.contributions.contribute({
      id: "topbar:topbar",
      contract: "shadowcat.surface:topbar",
      component: TopBar,
      props: {
        registerKeybinding: (bindingId: string, opts: KeybindingOptions) => ctx.keybindings.register(bindingId, opts),
        invitePrompt: {
          isDismissed: (world: string) => ctx.settings.getUser()[PROMPT_DISMISSED_PREFIX + world] === true,
          dismiss: (world: string) => {
            ctx.settings.setUser({ [PROMPT_DISMISSED_PREFIX + world]: true }).catch((error) => ctx.logger.warn("topbar: could not save the invite prompt dismissal", error));
          },
        },
      },
    });
  },
};
