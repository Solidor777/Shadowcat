// The notice an undo, a redo or a jump through the history leaves behind, shared by the top bar's
// buttons and shortcuts and the history panel.
import { documentName, type AppContext } from "@shadowcat/ui-kit";
import type { UndoResult } from "@shadowcat/core";

/** One line per kind of warning, naming the document when there is one and the tab has its name,
 * else counting the documents.
 * @param ctx The app context.
 * @param warnings The warnings of the result.
 * @returns The lines.
 * @example
 * ```
 * // private helper; not part of the public API
 * declare const ctx: AppContext;
 * warningLines(ctx, [{ kind: "gone", document: "doc-1", doc_type: "token", field: null }]);
 * ```
 */
function warningLines(ctx: AppContext, warnings: UndoResult["warnings"]): string[] {
  const groups = new Map<string, Set<string>>();
  for (const { kind, document, doc_type, field } of warnings) {
    let key: string = kind;
    // The document itself is still there when the warning is about a part of it.
    if ((kind === "gone" || kind === "already_there") && field !== null) key = `${kind}Part`;
    else if (kind === "link_gone" && ctx.role === "gm") key = "link_goneGm";
    // An asset is a file, not a document, so it has its own words.
    else if (kind === "moved_to_top" && doc_type === "asset") key = "moved_to_topAsset";
    groups.set(key, (groups.get(key) ?? new Set()).add(document));
  }
  return [...groups].map(([key, documents]) => {
    const only = documents.size === 1 ? ctx.documents.get([...documents][0]) : undefined;
    const name = only ? documentName(ctx, only) : null;
    return name ? ctx.t(`history.warning.${key}`, { name }) : ctx.plural(`history.warningMany.${key}`, documents.size);
  });
}

/** Tells the person what did not go as asked: one notice for the whole run, or none when
 * everything went back as it was.
 * @param ctx The app context.
 * @param direction Which way the history moved.
 * @param result The outcome.
 * @example
 * ```
 * declare const ctx: AppContext;
 * notifyUndo(ctx, "undo", await ctx.undo.undo());
 * ```
 */
export function notifyUndo(ctx: AppContext, direction: "undo" | "redo", result: UndoResult): void {
  const lines = warningLines(ctx, result.warnings);
  if (lines.length > 0) lines.unshift(ctx.t(direction === "undo" ? "history.undone" : "history.redone"));
  // "empty" is a request with nothing left to do, which needs no words.
  if (!result.ok && result.reason !== "empty") {
    const { reason, detail } = result;
    if (reason === "offline" || reason === "paused") lines.push(ctx.t(`history.${direction}.${reason}`));
    else {
      const text = ctx.t(reason === "impossible" ? "history.removed" : `history.${direction}.refused`);
      lines.push(detail ? `${text}: ${detail}` : text);
    }
  }
  if (lines.length > 0) ctx.notify(lines.join("\n"), "warning");
}
