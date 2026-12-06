import { describe, expect, it } from "vitest";
import { lengthToPx, placeCard, placementForLayout } from "./placement";
import type { Box, ElementSpot } from "./placement";

const card = { width: 200, height: 80 };
const viewport = { width: 1000, height: 800 };
const EM = 16;
/** The element every element-anchor test places the card around. */
const button: Box = { left: 400, top: 300, width: 100, height: 40 };

describe("lengthToPx", () => {
  it("reads numbers and px as pixels and em as the root font size", () => {
    expect(lengthToPx(12, EM)).toBe(12);
    expect(lengthToPx("12px", EM)).toBe(12);
    expect(lengthToPx("1em", EM)).toBe(16);
    expect(lengthToPx("0.5em", 20)).toBe(10);
    expect(lengthToPx("-1em", EM)).toBe(-16);
  });
});

describe("placeCard with a screen anchor", () => {
  it("leaves 1em between the card's bottom and the screen's bottom for bottom-middle, centred across", () => {
    expect(placeCard({ screen: "bottom-middle", offset: { y: "1em" } }, card, viewport, EM)).toEqual({
      left: 400,
      top: 800 - 80 - 16,
    });
  });

  it("insets from the named edges by the offset, with 0.75em as the edge default", () => {
    const gap = 12;
    expect(placeCard({ screen: "top-left" }, card, viewport, EM)).toEqual({ left: gap, top: gap });
    expect(placeCard({ screen: "top-right" }, card, viewport, EM)).toEqual({ left: 1000 - 200 - gap, top: gap });
    expect(placeCard({ screen: "bottom-left" }, card, viewport, EM)).toEqual({ left: gap, top: 800 - 80 - gap });
    expect(placeCard({ screen: "bottom-right", offset: { x: 5, y: "10px" } }, card, viewport, EM)).toEqual({
      left: 1000 - 200 - 5,
      top: 800 - 80 - 10,
    });
  });

  it("centres a centred axis by default and shifts right and down by a positive offset", () => {
    expect(placeCard({ screen: "centre" }, card, viewport, EM)).toEqual({ left: 400, top: 360 });
    expect(placeCard({ screen: "middle-left" }, card, viewport, EM)).toEqual({ left: 12, top: 360 });
    expect(placeCard({ screen: "centre", offset: { x: 30, y: "-1em" } }, card, viewport, EM)).toEqual({ left: 430, top: 344 });
  });

  it("adds the stack offset to the vertical offset", () => {
    expect(placeCard({ screen: "top-left", stackOffset: 50 }, card, viewport, EM)).toEqual({ left: 12, top: 62 });
    expect(placeCard({ screen: "bottom-left", stackOffset: 50 }, card, viewport, EM)).toEqual({ left: 12, top: 800 - 80 - 62 });
  });

  it("keeps the card fully on screen when the offset pushes it out", () => {
    expect(placeCard({ screen: "top-left", offset: { x: -50, y: -50 } }, card, viewport, EM)).toEqual({ left: 0, top: 0 });
    expect(placeCard({ screen: "bottom-right", offset: { x: -50, y: -50 } }, card, viewport, EM)).toEqual({
      left: 800,
      top: 720,
    });
    expect(placeCard({ screen: "centre", offset: { x: 5000, y: 5000 } }, card, viewport, EM)).toEqual({ left: 800, top: 720 });
  });

  it("pins a card wider than the viewport to the left edge", () => {
    expect(placeCard({ screen: "bottom-right" }, { width: 1200, height: 80 }, viewport, EM).left).toBe(0);
  });
});

describe("placeCard with an element anchor", () => {
  const around = (spot: ElementSpot, offset = {}) =>
    placeCard({ screen: "centre", element: { spot, box: button }, offset }, card, viewport, EM);

  it("leaves 1em between the card's top and the element's bottom for bottom-middle", () => {
    expect(around("bottom-middle", { y: "1em" })).toEqual({ left: 350, top: 300 + 40 + 16 });
  });

  it("puts middle-left just left of the element, centred on it", () => {
    expect(around("middle-left", { x: "1em" })).toEqual({ left: 400 - 16 - 200, top: 320 - 40 });
  });

  it("places all eight spots around the element with the default gap", () => {
    const gap = 12;
    expect(around("top-middle")).toEqual({ left: 350, top: 300 - gap - 80 });
    expect(around("middle-right")).toEqual({ left: 500 + gap, top: 280 });
    expect(around("top-left")).toEqual({ left: 400 - gap - 200, top: 300 - gap - 80 });
    expect(around("top-right")).toEqual({ left: 500 + gap, top: 300 - gap - 80 });
    expect(around("bottom-left")).toEqual({ left: 400 - gap - 200, top: 340 + gap });
    expect(around("bottom-right")).toEqual({ left: 500 + gap, top: 340 + gap });
  });

  it("shifts a centred axis by the offset", () => {
    expect(around("bottom-middle", { x: 20 })).toEqual({ left: 370, top: 352 });
  });

  it("flips to the opposite side when the first side has no room", () => {
    const nearTop: Box = { left: 400, top: 20, width: 100, height: 40 };
    expect(placeCard({ screen: "centre", element: { spot: "top-middle", box: nearTop } }, card, viewport, EM)).toEqual({
      left: 350,
      top: 60 + 12,
    });
    const nearLeft: Box = { left: 20, top: 300, width: 100, height: 40 };
    expect(placeCard({ screen: "centre", element: { spot: "middle-left", box: nearLeft } }, card, viewport, EM)).toEqual({
      left: 120 + 12,
      top: 280,
    });
    const nearBottomRight: Box = { left: 900, top: 740, width: 80, height: 40 };
    expect(placeCard({ screen: "centre", element: { spot: "bottom-right", box: nearBottomRight } }, card, viewport, EM)).toEqual({
      left: 900 - 12 - 200,
      top: 740 - 12 - 80,
    });
  });

  it("keeps the card on screen after the flip when neither side has room", () => {
    const tall: Box = { left: 400, top: 10, width: 100, height: 780 };
    const placed = placeCard({ screen: "centre", element: { spot: "bottom-middle", box: tall } }, card, viewport, EM);
    expect(placed.top).toBeGreaterThanOrEqual(0);
    expect(placed.top + 80).toBeLessThanOrEqual(800);
  });

  it("uses the screen anchor when the element is missing, empty or off screen", () => {
    const expected = placeCard({ screen: "bottom-right", offset: { y: "1em" } }, card, viewport, EM);
    for (const box of [null, { left: 0, top: 0, width: 0, height: 0 }, { left: 2000, top: 10, width: 50, height: 50 }, { left: -300, top: 10, width: 50, height: 50 }]) {
      expect(placeCard({ screen: "bottom-right", offset: { y: "1em" }, element: { spot: "top-middle", box } }, card, viewport, EM)).toEqual(expected);
    }
  });

  it("anchors to an element that is only partly on screen", () => {
    const partly: Box = { left: -50, top: 300, width: 100, height: 40 };
    expect(placeCard({ screen: "centre", element: { spot: "bottom-middle", box: partly } }, card, viewport, EM)).toEqual({
      left: 0,
      top: 352,
    });
  });
});

describe("placeCard with an inside element anchor", () => {
  /** The element every inside-anchor test places the card in. */
  const stage: Box = { left: 100, top: 50, width: 800, height: 600 };
  /** An inside element anchor at `spot` of `box`.
   * @param spot The corner or edge of the element the card sits in.
   * @param box The element's measured box, or `null` when it is not mounted.
   * @returns The resolved element anchor.
   * @example const anchor = inside("bottom-right");
   */
  const inside = (spot: ElementSpot, box: Box | null = stage) => ({ spot, box, inside: true }) as const;

  it("puts a bottom-right card in the element's bottom-right corner, 0.75em from each edge", () => {
    expect(placeCard({ screen: "bottom-right", element: inside("bottom-right") }, card, viewport, EM)).toEqual({ left: 688, top: 558 });
    expect(placeCard({ screen: "bottom-right", element: inside("top-left") }, card, viewport, EM)).toEqual({ left: 112, top: 62 });
  });

  it("centres a bottom-middle card across the element and leaves the offset between the card's bottom and the element's bottom", () => {
    expect(placeCard({ screen: "bottom-right", element: inside("bottom-middle"), offset: { y: "1em" } }, card, viewport, EM)).toEqual({
      left: 400,
      top: 554,
    });
  });

  it("grows a bottom stack upward and a top stack downward", () => {
    expect(placeCard({ screen: "bottom-right", element: inside("bottom-right"), stackOffset: 50 }, card, viewport, EM).top).toBe(508);
    expect(placeCard({ screen: "bottom-right", element: inside("top-left"), stackOffset: 50 }, card, viewport, EM).top).toBe(112);
  });

  it("keeps an inside card on screen when the element reaches past the viewport", () => {
    const past: Box = { left: 600, top: 500, width: 800, height: 600 };
    expect(placeCard({ screen: "bottom-right", element: inside("bottom-right", past) }, card, viewport, EM)).toEqual({ left: 800, top: 720 });
  });

  it("uses the screen spot while the element has no box", () => {
    expect(placeCard({ screen: "top-left", element: inside("bottom-right", null) }, card, viewport, EM)).toEqual({ left: 12, top: 12 });
  });
});

describe("placementForLayout", () => {
  const placement = { screen: "top-left", offset: { x: 1 }, compact: { screen: "bottom-middle", element: { id: "a.b", spot: "top-middle" } } } as const;

  it("returns the compact placement on the phone layout and drops the compact member elsewhere", () => {
    expect(placementForLayout(placement, true)).toEqual({ screen: "bottom-middle", element: { id: "a.b", spot: "top-middle" } });
    expect(placementForLayout(placement, false)).toEqual({ screen: "top-left", offset: { x: 1 } });
  });

  it("keeps the placement on the phone layout when it gives no compact one", () => {
    expect(placementForLayout({ screen: "centre" }, true)).toEqual({ screen: "centre" });
  });
});
