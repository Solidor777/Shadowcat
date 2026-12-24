import { apiPath, PANEL_CONTRACT, ServerConfigSchema, STAGE_OVERLAY_CONTRACT, type KeybindingOptions, type Module } from "@shadowcat/core";
import TopBar from "./TopBar.svelte";
import HistoryPanel from "./HistoryPanel.svelte";
import SessionPauseBanner from "./SessionPauseBanner.svelte";

/** Slice-key prefix for the per-world "Invite your players" prompt dismissal; one flat key per
 * world so two sessions dismissing in different worlds never overwrite each other. */
const PROMPT_DISMISSED_PREFIX = "invitePromptDismissed:";

/**
 * Reads the server's `onboarding_enabled` switch from the public `GET /api/config` body, the same
 * switch the guided tours obey: an operator who turns first-run guidance off gets no invite card.
 * Only an explicit `false` suppresses it; a failed or unparseable read means allowed.
 * @returns `false` only when the server reports `onboarding_enabled: false`.
 * @example
 * ```ts
 * // private function; not part of the public API — read once by the invite prompt seam
 * const allowed = await fetchFirstRunGuidanceEnabled();
 * ```
 */
async function fetchFirstRunGuidanceEnabled(): Promise<boolean> {
  try {
    const res = await fetch(apiPath("/api/config"), { headers: { accept: "application/json" } });
    if (!res.ok) return true;
    const parsed = ServerConfigSchema.safeParse(await res.json());
    return parsed.success ? parsed.data.onboarding_enabled : true;
  } catch {
    return true;
  }
}

/** Top bar panel. Requires core-ui's topbar region; contributes TopBar into it, and the session
 * pause banner and tint into the stage overlay layer, and the history panel for every role. */
export const topBar: Module = {
  manifest: {
    id: "topbar",
    version: "0.1.0",
    dependencies: { "core-ui": "^0.1.0" },
    requires: ["shadowcat.surface:topbar", PANEL_CONTRACT],
    provides: [{ contract: STAGE_OVERLAY_CONTRACT, cardinality: "multi" }],
  },
  register(ctx) {
    // The server flag is fixed for the life of the process, so one read serves every decision.
    let guidanceEnabled: Promise<boolean> | null = null;
    ctx.contributions.contribute({
      id: "topbar:history",
      contract: PANEL_CONTRACT,
      order: 12,
      component: HistoryPanel,
      panel: { icon: "history", labelKey: "history.tab", group: "play" },
    });
    ctx.contributions.contribute({ id: "topbar:pause-banner", contract: STAGE_OVERLAY_CONTRACT, component: SessionPauseBanner });
    ctx.contributions.contribute({
      id: "topbar:topbar",
      contract: "shadowcat.surface:topbar",
      component: TopBar,
      props: {
        registerKeybinding: (bindingId: string, opts: KeybindingOptions) => ctx.keybindings.register(bindingId, opts),
        invitePrompt: {
          isEnabled: () => (guidanceEnabled ??= fetchFirstRunGuidanceEnabled()),
          isDismissed: (world: string) => ctx.settings.getUser()[PROMPT_DISMISSED_PREFIX + world] === true,
          dismiss: (world: string) => {
            ctx.settings.setUser({ [PROMPT_DISMISSED_PREFIX + world]: true }).catch((error) => ctx.logger.warn("topbar: could not save the invite prompt dismissal", error));
          },
        },
      },
    });
  },
};
