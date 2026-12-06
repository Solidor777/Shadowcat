// Shared stacking for floating cards that sit at the same anchor: each card ahead of one in the
// stack pushes it further from the anchor, so cards never cover one another. DOM-free; the placement
// action in `@shadowcat/ui-kit` reports each card's height and reads its offset.

import type { CardPlacement } from "./placement";

/** One card's seat in a stack. */
export interface CardStackMember {
  /** Reports the card's current height in pixels; `0` marks a card that takes no room.
   * @param px The card's height. */
  setHeight(px: number): void;
  /** The room taken by the cards ahead of this one.
   * @param gap The gap in pixels between two cards.
   * @returns The sum of each earlier card's height plus one gap, skipping cards of height `0`. */
  offset(gap: number): number;
  /** Removes the card from the stack. */
  leave(): void;
}

/** A `CardStacks.subscribe` callback, invoked with no arguments on any change. */
export type CardStacksListener = () => void;

/** The stack key of a placement: equal placements share a key and so share a stack. A missing
 * placement is the shell's default placement, keyed `"default"`.
 * @param placement The card's placement, or `undefined` for the default.
 * @returns A string equal for equal placements.
 * @example
 * ```ts
 * import { placementKey } from "@shadowcat/core";
 *
 * placementKey({ screen: "top-left" }) === placementKey({ screen: "top-left" }); // true
 * placementKey(undefined); // "default"
 * ```
 */
export function placementKey(placement: CardPlacement | undefined): string {
  if (placement === undefined) return "default";
  const { screen, element, offset, compact } = placement;
  return JSON.stringify([
    screen,
    element?.id ?? null,
    element?.spot ?? null,
    element?.inside ?? null,
    offset?.x ?? null,
    offset?.y ?? null,
    compact === undefined ? null : [compact.screen, compact.element?.id ?? null, compact.element?.spot ?? null, compact.element?.inside ?? null, compact.offset?.x ?? null, compact.offset?.y ?? null],
  ]);
}

/** One card's entry in a stack. */
interface StackEntry {
  /** The card's last reported height in pixels. */
  height: number;
}

/** Registry of card stacks, one per placement key. A card joins when it mounts, reports its height,
 * and reads the offset its predecessors leave it; every change notifies subscribers so the cards
 * re-place. Order is join order, so the card that appeared first stays nearest the anchor. */
export class CardStacks {
  /** Members of each stack, in join order, with their last reported height. */
  #stacks = new Map<string, StackEntry[]>();
  /** Subscribers notified on every change. */
  #listeners = new Set<CardStacksListener>();

  /** Adds a card to the stack for `key`.
   * @param key The stack key, from `placementKey`.
   * @returns The card's seat.
   * @example
   * ```ts
   * import { CardStacks } from "@shadowcat/core";
   *
   * const stacks = new CardStacks();
   * const first = stacks.join("k");
   * const second = stacks.join("k");
   * first.setHeight(40);
   * second.offset(8); // 48
   * ```
   */
  join(key: string): CardStackMember {
    const entry = { height: 0 };
    const members = this.#stacks.get(key) ?? [];
    members.push(entry);
    this.#stacks.set(key, members);
    this.#emit();
    return {
      setHeight: (px) => {
        if (entry.height === px) return;
        entry.height = px;
        this.#emit();
      },
      offset: (gap) => {
        let sum = 0;
        for (const m of this.#stacks.get(key) ?? []) {
          if (m === entry) break;
          if (m.height > 0) sum += m.height + gap;
        }
        return sum;
      },
      leave: () => {
        const left = (this.#stacks.get(key) ?? []).filter((m) => m !== entry);
        if (left.length > 0) this.#stacks.set(key, left);
        else this.#stacks.delete(key);
        this.#emit();
      },
    };
  }

  /** Notifies `listener` on every join, leave and height change.
   * @param listener Called with no arguments after a change.
   * @returns An unsubscribe function.
   * @example
   * ```ts
   * import { CardStacks } from "@shadowcat/core";
   *
   * const stop = new CardStacks().subscribe(() => {});
   * stop();
   * ```
   */
  subscribe(listener: CardStacksListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Notifies every subscriber.
   * @example
   * ```
   * // private method; called by join, leave and setHeight
   * this.#emit();
   * ```
   */
  #emit(): void {
    for (const fn of [...this.#listeners]) fn();
  }
}
