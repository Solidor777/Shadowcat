import type { CheckpointEntry, LeftOut, RestoreReport, SavedRow, SavedSettingsView } from "@shadowcat/types";
import { docTypeLabel, type AppContext } from "@shadowcat/ui-kit";

/** How many documents a restore question names before it counts the rest. */
const NAMED = 5;

/** What is about to be restored. */
export interface RestoreSubject {
  /** The checkpoint or the single backup. */
  item: SavedRow;
  /** The documents that go back; `null` when the item goes back as a whole without naming any
   * (the world, or the settings). For a single backup: what its checkpoint holds, or `null` when
   * no checkpoint holds it. */
  chosen: CheckpointEntry[] | null;
  /** The saved settings of a settings backup, as this person may see them. */
  settings: SavedSettingsView | null;
}

/** The text of one question, as keys and parameters for `confirmDialog`. */
export interface RestoreQuestion {
  /** The title's key. */
  titleKey: string;
  /** The message's key. */
  messageKey: string;
  /** The message's parameters. */
  messageParams: Record<string, string | number>;
}

/**
 * The question to ask before a restore.
 *
 * @param ctx - The translator.
 * @param what - What is about to be restored.
 * @returns The title and message.
 * @example
 * restoreText(ctx, { item: checkpoint, chosen: null, settings: null });
 */
export function restoreText(ctx: Pick<AppContext, "t">, what: RestoreSubject): RestoreQuestion {
  const { item, chosen, settings } = what;
  /**
   * A question about documents going back.
   * @param messageKey The message's key.
   * @param messageParams The message's parameters.
   * @returns The question.
   * @example
   * documents("backupBrowser.restoreOne", { name });
   */
  const documents = (messageKey: string, messageParams: Record<string, string | number>): RestoreQuestion => ({
    titleKey: "backupBrowser.restoreTitle",
    messageKey,
    messageParams,
  });
  if (item.kind === "checkpoint" && item.scope.kind === "settings") {
    const forwarding = settings?.port_forwarding ?? null;
    const suffix = forwarding === null ? "" : forwarding ? "ForwardingOn" : "ForwardingOff";
    return {
      titleKey: "backupBrowser.restoreSettingsTitle",
      messageKey: `backupBrowser.restoreSettings${suffix}`,
      messageParams: { name: item.name },
    };
  }
  if (item.kind === "backup") {
    const name = item.document_name ?? docTypeLabel(ctx.t, item.doc_type);
    const document = item.id.split(".")[0];
    const alone = chosen?.some((entry) => entry.parent_id === document) ?? false;
    return documents(alone ? "backupBrowser.restoreAlone" : "backupBrowser.restoreOne", { name });
  }
  if (item.kind === "checkpoint" && chosen === null) {
    return { titleKey: "backupBrowser.restoreWorldTitle", messageKey: "backupBrowser.restoreWorld", messageParams: { name: item.name } };
  }
  const names = (chosen ?? []).map((entry) => entry.name ?? docTypeLabel(ctx.t, entry.doc_type));
  if (names.length === 1) return documents("backupBrowser.restoreOne", { name: names[0] });
  const listed = names.slice(0, NAMED).join(", ");
  if (names.length <= NAMED) return documents("backupBrowser.restoreSeveral", { count: names.length, names: listed });
  return documents("backupBrowser.restoreMany", { count: names.length, names: listed, rest: names.length - NAMED });
}

/**
 * What a finished restore says.
 *
 * @param ctx - The translator.
 * @param report - What the server did.
 * @param nameOf - The name to show for a document id.
 * @returns The notice.
 * @example
 * restoredText(ctx, report, (id) => id);
 */
export function restoredText(ctx: Pick<AppContext, "t">, report: RestoreReport, nameOf: (id: string) => string): string {
  const { changed, created, removed } = report;
  // A restore that writes saves the present state first. With no document counted, what it wrote is
  // the settings rows or port forwarding.
  const unchanged = report.safety ? "backupBrowser.restoredSettings" : "backupBrowser.restoredNothing";
  const parts = [
    changed + created + removed === 0 ? ctx.t(unchanged) : ctx.t("backupBrowser.restored", { changed, created, removed }),
  ];
  if (report.moved_to_top.length > 0) {
    parts.push(ctx.t("backupBrowser.movedToTop", { names: report.moved_to_top.map(nameOf).join(", ") }));
  }
  const modules = report.left_out.filter((left): left is Extract<LeftOut, Record<"kind", "module">> => left.kind === "module");
  if (modules.length > 0) {
    parts.push(ctx.t("backupBrowser.modulesLeftOut", { names: modules.map((left) => left.id).join(", ") }));
  }
  if (report.left_out.some((left) => left.kind === "port_forwarding")) {
    parts.push(ctx.t("backupBrowser.forwardingFixed"));
  }
  return parts.join(" ");
}
