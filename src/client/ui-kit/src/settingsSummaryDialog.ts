import type { AppContext } from "./appContext";
import { dialogQueue, type SummaryGroup } from "./dialogQueue.svelte";
import type { ImportPlan } from "./settingsTransfer";

/** The `UnusedModuleSettings.moduleId` prefix that marks a scene absent from the target world. */
const SCENE_PREFIX = "scene:";

/**
 * Shows the result of a settings import in a dialog and resolves once it is dismissed. Scenes of the
 * file that this world lacks are counted under their own line; the other kept-unused entries are modules.
 * @param ctx - Supplies the translator `t`.
 * @param plan - What the import applied, kept unused and skipped.
 * @returns Resolves when the user dismisses the dialog.
 * @example
 * await settingsSummaryDialog(ctx, { core: {}, modules: {}, unused: [], skipped: [], appliedCount: 2 });
 */
export function settingsSummaryDialog(ctx: Pick<AppContext, "t">, plan: ImportPlan): Promise<void> {
  const modules = plan.unused.filter((unused) => !unused.moduleId.startsWith(SCENE_PREFIX));
  const scenes = plan.unused.length - modules.length;
  const groups: SummaryGroup[] = [];
  if (modules.length > 0) {
    groups.push({ testId: "settings-summary-unused", heading: ctx.t("ui.settingsSummaryUnused"), items: modules.map((unused) => unused.moduleId) });
  }
  if (scenes > 0) {
    groups.push({ testId: "settings-summary-scenes", heading: ctx.t("ui.settingsSummaryScenes", { count: scenes }), items: [] });
  }
  if (plan.skipped.length > 0) {
    groups.push({ testId: "settings-summary-skipped", heading: ctx.t("ui.settingsSummarySkipped"), items: plan.skipped.map((skipped) => skipped.key) });
  }
  return new Promise<void>((resolve) => {
    dialogQueue.open((id) => ({
      id,
      kind: "summary",
      title: ctx.t("ui.settingsSummaryTitle"),
      message: ctx.t("ui.settingsSummaryApplied", { count: plan.appliedCount }),
      groups,
      doneLabel: ctx.t("ui.settingsSummaryClose"),
      settle: () => {
        dialogQueue.close(id);
        resolve();
      },
    }));
  });
}
