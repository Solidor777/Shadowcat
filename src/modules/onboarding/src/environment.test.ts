import { afterEach, describe, expect, it, vi } from "vitest";
import { TOUR_ANCHOR_ATTR } from "@shadowcat/core";
import type { AppContext } from "@shadowcat/ui-kit";
import { appEnvironment } from "./environment";

/** Appends an anchor element to the document, reporting a box only when `rendered`.
 * @param id The anchor id.
 * @param rendered Whether the element has a layout box.
 * @example
 * ```ts
 * anchor("example.a", true);
 * ```
 */
function anchor(id: string, rendered: boolean): void {
  const el = document.createElement("div");
  el.setAttribute(TOUR_ANCHOR_ATTR, id);
  el.getClientRects = () => (rendered ? [{}] : []) as unknown as DOMRectList;
  document.body.append(el);
}

/** A context that exposes only what `appEnvironment` reads.
 * @param revealAnchor The panels' reveal.
 * @returns The context.
 * @example
 * ```ts
 * context(() => false);
 * ```
 */
function context(revealAnchor: (anchor: string) => boolean): AppContext {
  return { panels: { revealAnchor } } as unknown as AppContext;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("appEnvironment", () => {
  it("resolves an anchor that has a box", () => {
    anchor("example.shown", true);
    expect(appEnvironment(context(() => false), document).resolve("example.shown")).not.toBeNull();
  });

  it("treats an anchor inside a hidden slot (a closed panel) as not on screen", () => {
    anchor("example.hidden", false);
    expect(appEnvironment(context(() => false), document).resolve("example.hidden")).toBeNull();
  });

  it("asks the panels to reveal the anchor", () => {
    const revealAnchor = vi.fn(() => true);
    appEnvironment(context(revealAnchor), document).reveal("example.hidden");
    expect(revealAnchor).toHaveBeenCalledWith("example.hidden");
  });
});
