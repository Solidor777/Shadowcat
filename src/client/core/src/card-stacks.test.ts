import { describe, expect, it, vi } from "vitest";
import { CardStacks, placementKey } from "./card-stacks";

describe("placementKey", () => {
  it("differs when only the compact placement differs", () => {
    const plain = placementKey({ screen: "top-left" });
    expect(placementKey({ screen: "top-left", compact: { screen: "bottom-middle" } })).not.toBe(plain);
    expect(placementKey({ screen: "top-left", compact: { screen: "bottom-middle" } })).toBe(placementKey({ screen: "top-left", compact: { screen: "bottom-middle" } }));
  });

  it("is equal for equal placements and differs when any part differs", () => {
    const a = placementKey({ screen: "top-left", offset: { x: "1em" } });
    expect(placementKey({ screen: "top-left", offset: { x: "1em" } })).toBe(a);
    expect(placementKey({ screen: "top-right", offset: { x: "1em" } })).not.toBe(a);
    expect(placementKey({ screen: "top-left", offset: { x: "2em" } })).not.toBe(a);
    expect(placementKey({ screen: "top-left", element: { id: "a", spot: "top-middle" } })).not.toBe(placementKey({ screen: "top-left" }));
  });

  it("differs when only the element anchor's inside flag differs", () => {
    const outside = { screen: "bottom-right", element: { id: "stage.canvas", spot: "bottom-right" } } as const;
    const within = { screen: "bottom-right", element: { id: "stage.canvas", spot: "bottom-right", inside: true } } as const;
    expect(placementKey(within)).not.toBe(placementKey(outside));
    expect(placementKey({ ...within, compact: within })).not.toBe(placementKey({ ...outside, compact: outside }));
    expect(placementKey({ screen: "top-left", compact: within })).not.toBe(placementKey({ screen: "top-left", compact: outside }));
  });

  it("keys a missing placement as the default", () => {
    expect(placementKey(undefined)).toBe("default");
  });
});

describe("CardStacks", () => {
  it("offsets each card by the earlier cards' heights plus a gap each, skipping empty cards", () => {
    const stacks = new CardStacks();
    const first = stacks.join("k");
    const empty = stacks.join("k");
    const third = stacks.join("k");
    first.setHeight(40);
    third.setHeight(20);
    expect(first.offset(8)).toBe(0);
    expect(empty.offset(8)).toBe(48);
    expect(third.offset(8)).toBe(48);
  });

  it("keeps stacks with different keys apart", () => {
    const stacks = new CardStacks();
    const a = stacks.join("a");
    const b = stacks.join("b");
    a.setHeight(40);
    expect(b.offset(8)).toBe(0);
  });

  it("moves the later cards up when an earlier card leaves", () => {
    const stacks = new CardStacks();
    const first = stacks.join("k");
    const second = stacks.join("k");
    first.setHeight(40);
    expect(second.offset(8)).toBe(48);
    first.leave();
    expect(second.offset(8)).toBe(0);
  });

  it("notifies subscribers on a join, a changed height and a leave, but not on an unchanged height", () => {
    const stacks = new CardStacks();
    const listener = vi.fn();
    const stop = stacks.subscribe(listener);
    const m = stacks.join("k");
    m.setHeight(10);
    m.setHeight(10);
    m.leave();
    expect(listener).toHaveBeenCalledTimes(3);
    stop();
    stacks.join("k");
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
