import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DEFAULT_DUCK_DEPTH } from "@shadowcat/core";
import { DuckSourcesController } from "./controller";
import {
  DEFAULT_DUCKING_PREFERENCES,
  DUCKING_MIRROR_STORAGE_KEY,
  readDuckingMirror,
  type DuckingPreferences,
} from "./duckingMirror";
import { createDuckingTransfer } from "./duckingTransfer";
import { makeBindings } from "./__fixtures__/bindings";

const logger = { debug() {}, warn() {}, error() {} };

/** A controller with a recording depth accessor and spied microphone seams. */
interface Rig {
  /** The controller under test. */
  controller: DuckSourcesController;
  /** The depth setter the accessor records into. */
  setDepth: ReturnType<typeof vi.fn>;
  /** The microphone toggle seam. */
  micToggle: ReturnType<typeof vi.fn>;
  /** The microphone sensitivity seam. */
  micSetSensitivity: ReturnType<typeof vi.fn>;
}

/**
 * Builds a controller whose depth accessor starts at `0.2` and whose microphone seams are spies.
 * @returns The controller and its spies.
 * @example
 * ```
 * const { controller } = rig();
 * ```
 */
function rig(): Rig {
  const controller = new DuckSourcesController(
    DEFAULT_DUCKING_PREFERENCES,
    logger,
    makeBindings(new EventTarget()).bindings,
  );
  let current = 0.2;
  const setDepth = vi.fn((depth: number) => {
    current = depth;
  });
  controller.depth = { get: () => current, set: setDepth };
  const micToggle = vi.fn().mockResolvedValue(null);
  const micSetSensitivity = vi.fn();
  controller.micToggle = micToggle;
  controller.micSetSensitivity = micSetSensitivity;
  return { controller, setDepth, micToggle, micSetSensitivity };
}

/**
 * Stores a preferences object under the mirror key.
 * @param prefs The preferences to store.
 * @example
 * ```
 * store(DEFAULT_DUCKING_PREFERENCES);
 * ```
 */
function store(prefs: DuckingPreferences): void {
  localStorage.setItem(DUCKING_MIRROR_STORAGE_KEY, JSON.stringify(prefs));
}

describe("createDuckingTransfer", () => {
  beforeEach(() => {
    localStorage.clear();
  });
  afterEach(() => {
    localStorage.clear();
  });

  it("reads the stored preferences and the live depth", () => {
    const stored = { ...DEFAULT_DUCKING_PREFERENCES, osPort: 4000, watchList: ["a.exe"] };
    store(stored);
    const { controller } = rig();
    const transfer = createDuckingTransfer(controller);
    expect(transfer.read()).toEqual({ preferences: stored, depth: 0.2 });
    controller.depth = null;
    expect(transfer.read()).toEqual({ preferences: stored, depth: null });
    controller.dispose();
  });

  it("accepts a valid snapshot and a partial one", () => {
    const { controller } = rig();
    const transfer = createDuckingTransfer(controller);
    expect(transfer.accepts({ preferences: DEFAULT_DUCKING_PREFERENCES, depth: 0.5 })).toBe(true);
    expect(transfer.accepts({ preferences: { osPort: 4000 } })).toBe(true);
    expect(transfer.accepts({ depth: null })).toBe(true);
    expect(transfer.accepts({})).toBe(true);
    controller.dispose();
  });

  it("refuses a non-object, an unknown key, a wrong type, a port of 0, a watch list holding a number and a depth of 2", () => {
    const { controller } = rig();
    const transfer = createDuckingTransfer(controller);
    expect(transfer.accepts(null)).toBe(false);
    expect(transfer.accepts("text")).toBe(false);
    expect(transfer.accepts({ other: 1 })).toBe(false);
    expect(transfer.accepts({ preferences: { unknown: true } })).toBe(false);
    expect(transfer.accepts({ preferences: { masterEnabled: "yes" } })).toBe(false);
    expect(transfer.accepts({ preferences: { osPort: 0 } })).toBe(false);
    expect(transfer.accepts({ preferences: { watchList: [1] } })).toBe(false);
    expect(transfer.accepts({ depth: 2 })).toBe(false);
    controller.dispose();
  });

  it("writes the merged preferences to the mirror and applies them", () => {
    store({ ...DEFAULT_DUCKING_PREFERENCES, osPort: 4000, watchList: ["a.exe"] });
    const { controller } = rig();
    const apply = vi.spyOn(controller, "applyPreferences");
    createDuckingTransfer(controller).write({ preferences: { keyEnabled: true } });
    const expected = { ...DEFAULT_DUCKING_PREFERENCES, osPort: 4000, watchList: ["a.exe"], keyEnabled: true };
    expect(readDuckingMirror(localStorage)).toEqual(expected);
    expect(apply).toHaveBeenCalledWith(expected);
    controller.dispose();
  });

  it("sets the depth through the accessor", () => {
    const { controller, setDepth } = rig();
    createDuckingTransfer(controller).write({ depth: 0.4 });
    expect(setDepth).toHaveBeenCalledWith(0.4);
    controller.dispose();
  });

  it("forwards a changed sensitivity", () => {
    const { controller, micSetSensitivity } = rig();
    createDuckingTransfer(controller).write({ preferences: { micSensitivity: 3 } });
    expect(micSetSensitivity).toHaveBeenCalledWith(3);
    controller.dispose();
  });

  it("turns the microphone on through micToggle only when its preference changed to on, and writes it back off on a denial", async () => {
    const { controller, micToggle } = rig();
    const transfer = createDuckingTransfer(controller);
    transfer.write({ preferences: { masterEnabled: true } });
    expect(micToggle).not.toHaveBeenCalled();
    transfer.write({ preferences: { micEnabled: true } });
    expect(micToggle).toHaveBeenCalledTimes(1);
    expect(micToggle).toHaveBeenCalledWith(true);
    transfer.write({ preferences: { micEnabled: true } });
    expect(micToggle).toHaveBeenCalledTimes(1);
    micToggle.mockResolvedValue("permission-denied");
    transfer.write({ preferences: { micEnabled: false } });
    transfer.write({ preferences: { micEnabled: true } });
    await vi.waitFor(() => {
      expect(readDuckingMirror(localStorage).micEnabled).toBe(false);
    });
    controller.dispose();
  });

  it("announces a change after a write and after a reset", () => {
    const { controller } = rig();
    const transfer = createDuckingTransfer(controller);
    const listener = vi.fn();
    const unsubscribe = controller.onValuesChanged(listener);
    transfer.write({ depth: 0.4 });
    expect(listener).toHaveBeenCalledTimes(1);
    transfer.reset();
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    transfer.write({ depth: 0.5 });
    expect(listener).toHaveBeenCalledTimes(2);
    controller.dispose();
  });

  it("reset restores the default preferences and the default depth and turns an enabled microphone off", () => {
    store({ ...DEFAULT_DUCKING_PREFERENCES, micEnabled: true, osPort: 4000, watchList: ["a.exe"] });
    const { controller, setDepth, micToggle } = rig();
    createDuckingTransfer(controller).reset();
    expect(readDuckingMirror(localStorage)).toEqual(DEFAULT_DUCKING_PREFERENCES);
    expect(setDepth).toHaveBeenCalledWith(DEFAULT_DUCK_DEPTH);
    expect(micToggle).toHaveBeenCalledWith(false);
    controller.dispose();
  });
});
