import { describe, expect, test } from "vitest";
import { ToursBridge } from "./toursBridge.svelte";

describe("ToursBridge", () => {
  test("starts idle", () => {
    expect(new ToursBridge().busy()).toBe(false);
  });

  test("busy follows what the tour engine reports", () => {
    const tours = new ToursBridge();
    tours.report(true);
    expect(tours.busy()).toBe(true);
    tours.report(false);
    expect(tours.busy()).toBe(false);
  });

  test("subscribers run on a change only, and stop after unsubscribing", () => {
    const tours = new ToursBridge();
    let calls = 0;
    const stop = tours.subscribe(() => calls++);
    tours.report(false);
    expect(calls).toBe(0);
    tours.report(true);
    tours.report(true);
    expect(calls).toBe(1);
    stop();
    tours.report(false);
    expect(calls).toBe(1);
  });
});
