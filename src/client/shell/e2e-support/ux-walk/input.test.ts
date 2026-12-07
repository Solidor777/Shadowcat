// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import type { Locator, Page } from "@playwright/test";
import { createWalkInput } from "./input";
import type { AimResult, StepSink } from "./input";
import { walkProfile } from "./profiles";
import type { InputKind } from "./records";

/** The calls a fake page and sink received. */
interface Recorded {
  /** The page to hand to `createWalkInput`. */
  page: Page;
  /** The sink to hand to `createWalkInput`. */
  sink: StepSink;
  /** The mouse click spy. */
  click: ReturnType<typeof vi.fn>;
  /** The touchscreen tap spy. */
  tap: ReturnType<typeof vi.fn>;
  /** The input kinds the sink received. */
  kinds: InputKind[];
  /** The aims the sink received. */
  aims: AimResult[];
}

/**
 * Builds a fake page with a mouse and a touchscreen, and a sink that records what it receives.
 * @returns The fakes and their spies.
 * @example
 * ```ts
 * const { page, sink } = fakes();
 * ```
 */
function fakes(): Recorded {
  const click = vi.fn(async () => undefined);
  const tap = vi.fn(async () => undefined);
  const kinds: InputKind[] = [];
  const aims: AimResult[] = [];
  const page = { mouse: { click }, touchscreen: { tap } } as unknown as Page;
  const sink: StepSink = {
    input: (kind) => kinds.push(kind),
    aim: (aim) => aims.push(aim),
    note: () => undefined,
    typed: () => undefined,
  };
  return { page, sink, click, tap, kinds, aims };
}

describe("walk input tapAt", () => {
  it("clicks the point on a pointer profile and records a tap with the given name", async () => {
    const f = fakes();
    const io = createWalkInput(f.page, walkProfile("desktop-1920", {}), f.sink);
    await io.tapAt({ x: 120, y: 80 }, "cell (5,5)");
    expect(f.click).toHaveBeenCalledWith(120, 80);
    expect(f.tap).not.toHaveBeenCalled();
    expect(f.kinds).toEqual(["tap"]);
    expect(f.aims).toEqual([{ point: { x: 120, y: 80 }, scrolled: false, target: "cell (5,5)" }]);
  });

  it("taps the point with the touchscreen on a touch profile", async () => {
    const f = fakes();
    const io = createWalkInput(f.page, walkProfile("ipad-portrait", {}), f.sink);
    await io.tapAt({ x: 40, y: 60 }, "cell (1,1)");
    expect(f.tap).toHaveBeenCalledWith(40, 60);
    expect(f.click).not.toHaveBeenCalled();
    expect(f.kinds).toEqual(["tap"]);
  });
});

describe("walk input tap aim", () => {
  it("waits for the control to come to rest before it reads where to press", async () => {
    const f = fakes();
    const calls: string[] = [];
    const probe = {
      box: { x: 238, y: 433, width: 149, height: 44 },
      reachable: true,
      viewport: { width: 1920, height: 1080 },
      clip: { x: 0, y: 0, width: 1920, height: 1080 },
      scroller: null,
      hit: null,
      target: { tag: "BUTTON", testId: null, className: null },
    };
    const control = {
      waitFor: async () => undefined,
      evaluate: async (fn: { name: string }) => {
        calls.push(fn.name);
        return fn.name === "probeElement" ? probe : undefined;
      },
    } as unknown as Locator;
    const io = createWalkInput(f.page, walkProfile("desktop-1920", {}), f.sink);
    await io.tap(control);
    expect(calls).toEqual(["waitForRest", "probeElement"]);
    expect(f.click).toHaveBeenCalledWith(312.5, 455);
  });
});
