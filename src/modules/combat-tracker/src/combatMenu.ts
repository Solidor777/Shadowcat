import type { ContextMenuItem } from "@shadowcat/ui-kit";
import type { Row } from "./model";

/** What each combatant-row menu entry does when chosen. */
export interface CombatRowActions {
  /** Opens the combatant's actor sheet. */
  update(): void;
  /** Clears the combatant's initiative score. */
  clear(): void;
  /** Rolls the combatant's initiative again. */
  reroll(): void;
  /** Removes the combatant from the combat, after a confirmation. */
  remove(): void;
}

/** What the viewer may do and where the row stands. */
export interface CombatMenuAccess {
  /** The viewer edits the combat. */
  gm: boolean;
  /** The viewer may act for this combatant. */
  owner: boolean;
  /** The row holds the current turn. */
  isTurn: boolean;
}

/**
 * Builds the context-menu entries for one combatant row. A GM gets every entry; an owner gets
 * Update and Re-roll; anyone else gets none, so the row shows no menu button. An event row has no
 * sheet and no initiative, so a GM gets only Remove for it. Remove is inert on the current turn:
 * the server refuses to remove the combatant taking its turn.
 * @param row The row the menu belongs to.
 * @param can What the viewer may do and where the row stands.
 * @param act What each entry runs when chosen.
 * @returns The entries in display order; empty when the viewer may do nothing.
 * @example
 * ```
 * import type { Row } from "./model";
 *
 * declare const row: Row;
 * combatMenuItems(row, { gm: true, owner: true, isTurn: false }, { update() {}, clear() {}, reroll() {}, remove() {} });
 * ```
 */
export function combatMenuItems(row: Row, can: CombatMenuAccess, act: CombatRowActions): ContextMenuItem[] {
  const remove: ContextMenuItem = { id: "remove", labelKey: "combatTracker.menuRemove", icon: "trash", danger: true, disabled: can.isTurn, action: act.remove };
  if (row.kind === "event") return can.gm ? [remove] : [];
  const items: ContextMenuItem[] = [];
  if (can.gm || can.owner) items.push({ id: "update", labelKey: "combatTracker.menuUpdate", icon: "pencil", action: act.update });
  if (can.gm) items.push({ id: "clear", labelKey: "combatTracker.menuClear", icon: "eraser", action: act.clear });
  if (can.gm || can.owner) items.push({ id: "reroll", labelKey: "combatTracker.menuReroll", icon: "dice", action: act.reroll });
  if (can.gm) items.push(remove);
  return items;
}
