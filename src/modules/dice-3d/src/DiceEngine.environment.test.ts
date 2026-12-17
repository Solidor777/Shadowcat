import { describe, it, expect, vi } from "vitest";

// Only the WebGL renderer is replaced (jsdom has no GL context); the reflection generator and the room are
// the real ones, so a generator built without a renderer fails here as it does in a browser.
vi.mock("three", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three")>();
  return {
    ...actual,
    WebGLRenderer: vi.fn().mockImplementation(function () {
      return { setSize: vi.fn(), setPixelRatio: vi.fn(), render: vi.fn(), dispose: vi.fn() };
    }),
  };
});

import { DiceEngine, type DieThrowSpec } from "./DiceEngine";

/** One d6 whose rolled face is 3. */
const D6: DieThrowSpec = { kind: { Numeric: { min: 1, max: 6 } }, labels: ["1", "2", "3", "4", "5", "6"], targetIndex: 2 };

describe("DiceEngine reflection environment", () => {
  it("disposing the engine during the first metal throw ends the throw quietly with no dice", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: false, pixelRatio: 1, color: "#2d6ee8", labelColor: "#ffffff", material: "metal" });
    await engine.init();
    const throwing = engine.throwDice([D6], "roll-env-dispose", { animate: false });
    engine.dispose();
    await expect(throwing).resolves.toEqual([]);
  }, 60000);

  it("disposing the engine during the first glass throw ends the throw quietly with no dice", async () => {
    const engine = new DiceEngine(document.createElement("canvas"), { antialias: false, pixelRatio: 1, color: "#2d6ee8", labelColor: "#ffffff", material: "glass" });
    await engine.init();
    const throwing = engine.throwDice([D6], "roll-env-dispose-glass", { animate: false });
    engine.dispose();
    await expect(throwing).resolves.toEqual([]);
  }, 60000);
});
