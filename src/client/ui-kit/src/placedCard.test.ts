import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardStacks, defaultCardPlacement, placedCard } from "./placedCard";

/** A fixed element whose measured size the test sets.
 * @param width The card's width.
 * @param height The card's height.
 * @returns The element, attached to the document.
 * @example const card = cardOf(200, 80);
 */
function cardOf(width: number, height: number): HTMLElement {
  const el = document.createElement("div");
  Object.defineProperty(el, "offsetWidth", { configurable: true, value: width });
  Object.defineProperty(el, "offsetHeight", { configurable: true, value: height });
  document.body.append(el);
  return el;
}

/** Appends an anchor element with a stubbed box.
 * @param id The anchor id.
 * @param box The element's box.
 * @returns The element.
 * @example const button = anchorAt("a.b", { left: 400, top: 300, width: 100, height: 40 });
 */
function anchorAt(id: string, box: { left: number; top: number; width: number; height: number }): HTMLElement {
  // `box` is read on every call, so a test can move the anchor by changing its fields.
  const el = document.createElement("button");
  el.setAttribute("data-tour", id);
  el.getBoundingClientRect = () => ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top }) as DOMRect;
  document.body.append(el);
  return el;
}

/** The stage canvas's box: the corner a card with no placement stands in. */
const STAGE_BOX = { left: 100, top: 50, width: 800, height: 600 };

beforeEach(() => {
  window.innerWidth = 1000;
  window.innerHeight = 800;
  document.documentElement.style.fontSize = "16px";
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

describe("placedCard", () => {
  it("writes a screen anchor's corner: 1em between the card's bottom and the screen's bottom for bottom-middle", () => {
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "bottom-middle", offset: { y: "1em" } } });
    expect([card.style.left, card.style.top]).toEqual(["400px", "704px"]);
    action.destroy();
  });

  it("writes an element anchor's corner: 1em between the card's top and the element's bottom for bottom-middle", () => {
    anchorAt("example.button", { left: 400, top: 300, width: 100, height: 40 });
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "centre", element: { id: "example.button", spot: "bottom-middle" }, offset: { y: "1em" } } });
    expect([card.style.left, card.style.top]).toEqual(["350px", "356px"]);
    action.destroy();
  });

  it("uses the screen anchor while the element is not mounted and follows it once it is", () => {
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 }, element: { id: "example.late", spot: "bottom-middle" } } });
    expect([card.style.left, card.style.top]).toEqual(["0px", "0px"]);
    anchorAt("example.late", { left: 400, top: 300, width: 100, height: 40 });
    window.dispatchEvent(new Event("resize"));
    expect([card.style.left, card.style.top]).toEqual(["350px", "340px"]);
    action.destroy();
  });

  it("follows an element that mounts after the card, with no window event", () => {
    vi.useFakeTimers();
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 }, element: { id: "example.later", spot: "bottom-middle" } } });
    anchorAt("example.later", { left: 400, top: 300, width: 100, height: 40 });
    vi.advanceTimersByTime(50);
    expect([card.style.left, card.style.top]).toEqual(["350px", "340px"]);
    action.destroy();
  });

  it("follows an element that moves without changing size, with no window event", () => {
    vi.useFakeTimers();
    const box = { left: 400, top: 300, width: 100, height: 40 };
    anchorAt("example.moved", box);
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 }, element: { id: "example.moved", spot: "bottom-middle" } } });
    expect([card.style.left, card.style.top]).toEqual(["350px", "340px"]);
    box.left = 100;
    box.top = 50;
    vi.advanceTimersByTime(50);
    expect([card.style.left, card.style.top]).toEqual(["50px", "90px"]);
    action.destroy();
  });

  it("uses the compact placement on the phone layout and the own placement on a wide one", () => {
    const real = window.matchMedia;
    const card = cardOf(200, 80);
    const placement = { screen: "top-left", offset: { x: 0, y: 0 }, compact: { screen: "bottom-right", offset: { x: 0, y: 0 } } } as const;
    window.matchMedia = ((query: string) => ({ matches: false, media: query }) as MediaQueryList) as typeof window.matchMedia;
    const action = placedCard(card, { placement });
    expect([card.style.left, card.style.top]).toEqual(["800px", "720px"]);
    window.matchMedia = ((query: string) => ({ matches: true, media: query }) as MediaQueryList) as typeof window.matchMedia;
    window.dispatchEvent(new Event("resize"));
    expect([card.style.left, card.style.top]).toEqual(["0px", "0px"]);
    action.destroy();
    window.matchMedia = real;
  });

  it("follows a compact element anchor only on the phone layout", () => {
    vi.useFakeTimers();
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query }) as MediaQueryList) as typeof window.matchMedia;
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 }, compact: { screen: "top-left", offset: { x: 0, y: 0 }, element: { id: "example.rail", spot: "top-middle" } } } });
    anchorAt("example.rail", { left: 400, top: 700, width: 100, height: 40 });
    vi.advanceTimersByTime(50);
    expect([card.style.left, card.style.top]).toEqual(["350px", "620px"]);
    action.destroy();
    window.matchMedia = real;
  });

  it("stops following when destroyed", () => {
    vi.useFakeTimers();
    const box = { left: 400, top: 300, width: 100, height: 40 };
    anchorAt("example.gone", box);
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 }, element: { id: "example.gone", spot: "bottom-middle" } } });
    action.destroy();
    box.left = 100;
    vi.advanceTimersByTime(50);
    expect(card.style.left).toBe("350px");
  });

  it("moves the card when the params change", () => {
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "top-left", offset: { x: 0, y: 0 } } });
    action.update({ placement: { screen: "bottom-right", offset: { x: 0, y: 0 } } });
    expect([card.style.left, card.style.top]).toEqual(["800px", "720px"]);
    action.destroy();
  });

  it("stacks cards with equal placements and moves the later one up when the earlier leaves", () => {
    const placement = { screen: "top-left", offset: { x: 0, y: 0 } } as const;
    const first = cardOf(200, 40);
    const second = cardOf(200, 30);
    const firstAction = placedCard(first, { placement });
    const secondAction = placedCard(second, { placement });
    window.dispatchEvent(new Event("resize"));
    expect([first.style.top, second.style.top]).toEqual(["0px", "48px"]);
    firstAction.destroy();
    expect(second.style.top).toBe("0px");
    secondAction.destroy();
  });

  it("does not stack a card that opts out, or cards with different placements", () => {
    const first = cardOf(200, 40);
    const alone = cardOf(200, 30);
    const other = cardOf(200, 30);
    const a = placedCard(first, { placement: { screen: "top-left", offset: { x: 0, y: 0 } } });
    const b = placedCard(alone, { placement: { screen: "top-left", offset: { x: 0, y: 0 } }, stacked: false });
    const c = placedCard(other, { placement: { screen: "top-left", offset: { x: 5, y: 0 } } });
    window.dispatchEvent(new Event("resize"));
    expect([alone.style.top, other.style.top]).toEqual(["0px", "0px"]);
    for (const x of [a, b, c]) x.destroy();
  });

  it("leaves the stack when destroyed", () => {
    const card = cardOf(200, 40);
    const action = placedCard(card, { placement: { screen: "top-left" } });
    action.destroy();
    const probe = cardStacks.join("probe");
    expect(probe.offset(8)).toBe(0);
    probe.leave();
  });
});

describe("placedCard inside an element's corner", () => {
  it("writes an inside element anchor's corner within the element's box", () => {
    anchorAt("stage.canvas", STAGE_BOX);
    const card = cardOf(200, 80);
    const action = placedCard(card, { placement: { screen: "bottom-right", element: { id: "stage.canvas", spot: "bottom-right", inside: true } } });
    expect([card.style.left, card.style.top]).toEqual(["688px", "558px"]);
    action.destroy();
  });

  it("a card with no placement stands in the stage canvas's bottom-right corner", () => {
    anchorAt("stage.canvas", STAGE_BOX);
    const card = cardOf(200, 80);
    const action = placedCard(card);
    expect([card.style.left, card.style.top]).toEqual(["688px", "558px"]);
    action.destroy();
  });

  it("a card with no placement takes the phone layout's top-left spot and ignores the stage canvas", () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: false, media: query }) as MediaQueryList) as typeof window.matchMedia;
    try {
      anchorAt("stage.canvas", STAGE_BOX);
      const card = cardOf(200, 80);
      const action = placedCard(card);
      expect(Number.parseFloat(card.style.left)).toBeLessThan(100);
      expect(Number.parseFloat(card.style.top)).toBeLessThan(100);
      action.destroy();
    } finally {
      window.matchMedia = real;
    }
  });

  it("a card with no placement follows the stage canvas when it mounts after the card", () => {
    vi.useFakeTimers();
    const card = cardOf(200, 80);
    const action = placedCard(card);
    expect([card.style.left, card.style.top]).toEqual(["788px", "708px"]);
    anchorAt("stage.canvas", STAGE_BOX);
    vi.advanceTimersByTime(50);
    expect([card.style.left, card.style.top]).toEqual(["688px", "558px"]);
    action.destroy();
  });

  it("a card with no placement follows the stage canvas when its box changes", () => {
    vi.useFakeTimers();
    const box = { ...STAGE_BOX };
    anchorAt("stage.canvas", box);
    const card = cardOf(200, 80);
    const action = placedCard(card);
    expect([card.style.left, card.style.top]).toEqual(["688px", "558px"]);
    box.width = 500;
    box.height = 300;
    vi.advanceTimersByTime(50);
    expect([card.style.left, card.style.top]).toEqual(["388px", "258px"]);
    action.destroy();
  });
});

describe("defaultCardPlacement", () => {
  it("is the stage canvas's bottom-right corner, with the phone layout's top-left spot under compact", () => {
    const placement = defaultCardPlacement();
    expect(placement.screen).toBe("bottom-right");
    expect(placement.element).toEqual({ id: "stage.canvas", spot: "bottom-right", inside: true });
    expect(placement.compact?.screen).toBe("top-left");
    expect(typeof placement.compact?.offset?.x).toBe("number");
  });
});
