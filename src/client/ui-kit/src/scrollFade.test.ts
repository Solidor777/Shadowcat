import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scrollFade } from "./scrollFade";

/** The geometry a scroll container reports. */
interface Geometry {
  /** Vertical scroll offset in CSS px. */
  scrollTop: number;
  /** Horizontal scroll offset in CSS px. */
  scrollLeft: number;
  /** Visible height in CSS px. */
  clientHeight: number;
  /** Full content height in CSS px. */
  scrollHeight: number;
  /** Visible width in CSS px. */
  clientWidth: number;
  /** Full content width in CSS px. */
  scrollWidth: number;
}

/** Geometry of a container whose content fits, scrolled to the origin. */
const FITS: Geometry = { scrollTop: 0, scrollLeft: 0, clientHeight: 100, scrollHeight: 100, clientWidth: 100, scrollWidth: 100 };

/** Resize observers created while a test runs; the fake pushes each one here. */
let observers: FakeResizeObserver[] = [];

/** A ResizeObserver whose callback a test fires by hand; jsdom has no layout, so nothing resizes on its own. */
class FakeResizeObserver {
  /** The callback the action registered. */
  readonly callback: () => void;
  /** Elements under observation. */
  readonly targets = new Set<Element>();

  /** Registers the observer so a test can fire it.
   * @param callback The function the action wants called on a size change.
   * @example
   * ```
   * new FakeResizeObserver(() => {});
   * ```
   */
  constructor(callback: () => void) {
    this.callback = callback;
    observers.push(this);
  }

  /** Starts watching an element.
   * @param target The element to watch.
   * @example
   * ```
   * new FakeResizeObserver(() => {}).observe(document.body);
   * ```
   */
  observe(target: Element): void {
    this.targets.add(target);
  }

  /** Stops watching an element.
   * @param target The element to stop watching.
   * @example
   * ```
   * new FakeResizeObserver(() => {}).unobserve(document.body);
   * ```
   */
  unobserve(target: Element): void {
    this.targets.delete(target);
  }

  /** Stops watching everything.
   * @example
   * ```
   * new FakeResizeObserver(() => {}).disconnect();
   * ```
   */
  disconnect(): void {
    this.targets.clear();
  }
}

/** Defines the scroll geometry a real layout would report on a node.
 * @param node The node to describe.
 * @param geometry The values to report; keys left out keep their earlier value.
 * @example
 * ```
 * setGeometry(document.createElement("div"), { scrollHeight: 300 });
 * ```
 */
function setGeometry(node: HTMLElement, geometry: Partial<Geometry>): void {
  for (const [key, value] of Object.entries(geometry)) {
    Object.defineProperty(node, key, { value, configurable: true, writable: true });
  }
}

/** Builds an attached container with the given geometry and runs the action on it.
 * @param geometry The scroll geometry to report; the rest fits.
 * @returns The node and the action's handle.
 * @example
 * ```
 * const { node, action } = mount({ scrollHeight: 300 });
 * ```
 */
function mount(geometry: Partial<Geometry>): { node: HTMLElement; action: { destroy(): void } } {
  const node = document.createElement("div");
  document.body.append(node);
  setGeometry(node, { ...FITS, ...geometry });
  const action = scrollFade(node);
  return { node, action };
}

/** Reports the fade edges a node is marked with, in a fixed order.
 * @param node The node to read.
 * @returns The edge names whose data attribute is "true".
 * @example
 * ```
 * edges(document.createElement("div")); // []
 * ```
 */
function edges(node: HTMLElement): string[] {
  const out: string[] = [];
  if (node.dataset.fadeTop === "true") out.push("top");
  if (node.dataset.fadeBottom === "true") out.push("bottom");
  if (node.dataset.fadeLeft === "true") out.push("left");
  if (node.dataset.fadeRight === "true") out.push("right");
  return out;
}

/** Counts the gradients in a node's inline mask.
 * @param node The node to read.
 * @returns The number of linear gradients in its mask-image.
 * @example
 * ```
 * gradients(document.createElement("div")); // 0
 * ```
 */
function gradients(node: HTMLElement): number {
  return (node.style.getPropertyValue("mask-image").match(/linear-gradient/g) ?? []).length;
}

/** Waits for the queued mutation observer callbacks to run.
 * @example
 * ```
 * await flushMutations();
 * ```
 */
async function flushMutations(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

const realObserver = globalThis.ResizeObserver;

beforeEach(() => {
  observers = [];
  globalThis.ResizeObserver = FakeResizeObserver as unknown as typeof ResizeObserver;
});

afterEach(() => {
  globalThis.ResizeObserver = realObserver;
  document.body.replaceChildren();
});

describe("scrollFade", () => {
  it("marks the bottom edge when content continues below", () => {
    const { node } = mount({ scrollTop: 0, clientHeight: 100, scrollHeight: 300 });
    expect(node.dataset.fadeBottom).toBe("true");
    expect(node.dataset.fadeTop).toBeUndefined();
    expect(node.style.getPropertyValue("mask-image")).not.toBe("");
  });

  it("marks both vertical edges in the middle", () => {
    const { node } = mount({ scrollTop: 100, clientHeight: 100, scrollHeight: 300 });
    expect(edges(node)).toEqual(["top", "bottom"]);
    expect(gradients(node)).toBeGreaterThan(0);
  });

  it("marks the top edge at the end", () => {
    const { node } = mount({ scrollTop: 200, clientHeight: 100, scrollHeight: 300 });
    expect(edges(node)).toEqual(["top"]);
  });

  it("marks left and right edges for a horizontal strip", () => {
    const { node } = mount({ scrollLeft: 100, clientWidth: 100, scrollWidth: 300 });
    expect(edges(node)).toEqual(["left", "right"]);
    expect(node.dataset.fadeTop).toBeUndefined();
    expect(node.dataset.fadeBottom).toBeUndefined();
  });

  it("combines two gradients when both axes overflow", () => {
    const { node } = mount({ scrollTop: 100, clientHeight: 100, scrollHeight: 300, scrollLeft: 100, clientWidth: 100, scrollWidth: 300 });
    expect(edges(node)).toEqual(["top", "bottom", "left", "right"]);
    expect(gradients(node)).toBe(2);
    expect(node.style.getPropertyValue("mask-composite")).toBe("intersect");
  });

  it("sets nothing for content that fits", () => {
    const { node } = mount({});
    expect(edges(node)).toEqual([]);
    expect(node.style.getPropertyValue("mask-image")).toBe("");
    expect(node.style.getPropertyValue("-webkit-mask-image")).toBe("");
  });

  it("ignores a 1 px overflow", () => {
    const { node } = mount({ clientHeight: 100, scrollHeight: 101 });
    expect(edges(node)).toEqual([]);
    expect(node.style.getPropertyValue("mask-image")).toBe("");
  });

  it("follows a scroll event", () => {
    const { node } = mount({ clientHeight: 100, scrollHeight: 300 });
    expect(edges(node)).toEqual(["bottom"]);
    setGeometry(node, { scrollTop: 200 });
    node.dispatchEvent(new Event("scroll"));
    expect(edges(node)).toEqual(["top"]);
  });

  it("re-reads when a child is added, with no scroll event", async () => {
    const { node } = mount({});
    expect(edges(node)).toEqual([]);
    setGeometry(node, { scrollHeight: 300 });
    node.append(document.createElement("p"));
    await flushMutations();
    expect(edges(node)).toEqual(["bottom"]);
  });

  it("re-reads when the node's size changes", () => {
    const { node } = mount({ clientHeight: 100, scrollHeight: 300 });
    expect(edges(node)).toEqual(["bottom"]);
    setGeometry(node, { clientHeight: 300 });
    for (const observer of observers) observer.callback();
    expect(edges(node)).toEqual([]);
  });

  it("removes attributes, mask and observers on destroy", async () => {
    const { node, action } = mount({ clientHeight: 100, scrollHeight: 300 });
    expect(edges(node)).toEqual(["bottom"]);
    action.destroy();
    expect(edges(node)).toEqual([]);
    expect(node.style.getPropertyValue("mask-image")).toBe("");
    expect(node.style.getPropertyValue("-webkit-mask-image")).toBe("");
    setGeometry(node, { scrollTop: 100, scrollHeight: 400 });
    node.dispatchEvent(new Event("scroll"));
    node.append(document.createElement("p"));
    await flushMutations();
    expect(edges(node)).toEqual([]);
    expect(node.style.getPropertyValue("mask-image")).toBe("");
    expect(observers.every((o) => o.targets.size === 0)).toBe(true);
  });
});
