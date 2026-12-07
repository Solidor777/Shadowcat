// @vitest-environment node
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Locator, Page } from "@playwright/test";

/** The writes the mocked file system received, in call order. */
const written: { file: string; data: string }[] = [];

vi.mock("node:fs/promises", () => ({
  mkdir: async () => undefined,
  writeFile: async (file: string, data: string) => {
    written.push({ file, data });
  },
}));

import { UnreachableControlError } from "./input";
import type { WalkInput } from "./input";
import { mediaDir, medianMs, resolveWalkLabel, stepFileName } from "./records";
import type { RunRecord } from "./records";
import { walkProfile } from "./profiles";
import { WalkSession } from "./session";

/** What the stub page was asked to do. */
interface Calls {
  /** Screenshot paths written. */
  shots: string[];
  /** Touch taps, as [x, y]. */
  taps: [number, number][];
  /** Keys pressed through the keyboard. */
  keys: string[];
  /** Text typed through the keyboard. */
  typed: string[];
  /** How many times the layout-shift slot was read. */
  shiftReads: number;
  /** The entrance-settle waits and screenshots, in call order. */
  order: string[];
}

/** The calls the current test's stub page recorded. */
let calls: Calls = { shots: [], taps: [], keys: [], typed: [], shiftReads: 0, order: [] };

/**
 * Builds a page stub that satisfies the session's and the input layer's reads and records its calls.
 * @returns The stub, typed as a page.
 * @example
 * ```ts
 * const page = stubPage();
 * ```
 */
function stubPage(): Page {
  const body = { waitFor: async () => undefined } as unknown as Locator;
  const cdp = { send: async () => undefined, detach: async () => undefined };
  return {
    locator: () => body,
    // The entrance-settle wait resolves at once: the stub has no animations.
    waitForFunction: async () => {
      calls.order.push("settle");
      return undefined;
    },
    screenshot: async (options: { path: string }) => {
      calls.order.push("shot");
      calls.shots.push(options.path);
      return Buffer.alloc(0);
    },
    // A string argument is the layout-shift read; any other read is the focused-field box.
    evaluate: async (_fn: unknown, arg?: unknown) => {
      if (typeof arg === "string") {
        calls.shiftReads += 1;
        return null;
      }
      return { x: 0, y: 1000, width: 200, height: 40 };
    },
    touchscreen: { tap: async (x: number, y: number) => calls.taps.push([x, y]) },
    keyboard: {
      press: async (key: string) => calls.keys.push(key),
      type: async (text: string) => calls.typed.push(text),
    },
    mouse: { click: async () => undefined, move: async () => undefined, wheel: async () => undefined },
    waitForTimeout: async () => undefined,
    context: () => ({ newCDPSession: async () => cdp }),
  } as unknown as Page;
}

/**
 * Builds a text-field stub whose probe says it is reachable and whose value is three characters long.
 * @returns The stub, typed as a locator.
 * @example
 * ```ts
 * const field = stubField();
 * ```
 */
function stubField(): Locator {
  const probe = {
    box: { x: 10, y: 1000, width: 200, height: 40 },
    reachable: true,
    viewport: { width: 1280, height: 1600 },
    clip: { x: 0, y: 0, width: 1280, height: 1600 },
    scroller: null,
    hit: null,
    target: { tag: "INPUT", testId: "name", className: null },
  };
  return {
    waitFor: async () => undefined,
    boundingBox: async () => ({ x: 10, y: 1000, width: 200, height: 40 }),
    // The aim reads the probe; the clear reads the field's text length.
    evaluate: async (fn: { name: string }) => (fn.name === "probeElement" ? probe : 3),
  } as unknown as Locator;
}

/**
 * Starts a session over the stub page under the shared media root.
 * @param profileId The device profile to run under.
 * @returns The started session.
 * @example
 * ```ts
 * const session = await startSession();
 * ```
 */
async function startSession(profileId: Parameters<typeof walkProfile>[0] = "desktop-1920"): Promise<WalkSession> {
  const session = new WalkSession({
    page: stubPage(),
    profile: walkProfile(profileId, {}),
    flowId: "gm-first-run",
    role: "gm",
    label: "latest",
    mediaRoot: path.join("m"),
    videoStartMs: Date.now(),
  });
  await session.start();
  return session;
}

/** The feedback that always succeeds immediately. */
const immediately = async (): Promise<void> => undefined;

/**
 * Reads the last `run.json` the mocked file system received.
 * @returns The parsed run record.
 * @example
 * ```ts
 * const run = lastRun();
 * ```
 */
function lastRun(): RunRecord {
  const entry = written.filter((w) => w.file.endsWith("run.json")).at(-1);
  if (entry === undefined) throw new Error("no run.json written");
  return JSON.parse(entry.data) as RunRecord;
}

beforeEach(() => {
  written.length = 0;
  calls = { shots: [], taps: [], keys: [], typed: [], shiftReads: 0, order: [] };
});

describe("walk records", () => {
  it("keeps every label in its own folder", () => {
    const before = mediaDir("/m", "before", "gm-first-run", "desktop-1920", "gm");
    const after = mediaDir("/m", "after", "gm-first-run", "desktop-1920", "gm");
    expect(before).toBe(path.join("/m", "before", "gm-first-run", "desktop-1920", "gm"));
    expect(after.startsWith(before)).toBe(false);
  });

  it("validates labels and step names", () => {
    expect(resolveWalkLabel({})).toBe("latest");
    expect(resolveWalkLabel({ UX_WALK_LABEL: "before" })).toBe("before");
    expect(() => resolveWalkLabel({ UX_WALK_LABEL: "../x" })).toThrow();
    expect(stepFileName(7, "open-scene-browser")).toBe("07-open-scene-browser.png");
    expect(() => stepFileName(1, "Open Scene")).toThrow();
  });

  it("takes the median of the floor samples", () => {
    expect(medianMs([5, 1, 3, 9, 7])).toBe(5);
    expect(medianMs([4, 2])).toBe(3);
  });

  it("lists only the files the run wrote, so a shorter re-run leaves no stale entries", async () => {
    const first = await startSession();
    for (const name of ["one", "two", "three"]) await first.step(name, async () => undefined, immediately);
    const firstRun = await first.finish("complete", null);
    expect(firstRun.steps.map((s) => s.file)).toEqual(["01-one.png", "02-two.png", "03-three.png"]);

    const second = await startSession();
    await second.step("only", async () => undefined, immediately);
    await second.finish("complete", null);
    expect(lastRun().steps.map((s) => s.file)).toEqual(["01-only.png"]);
    expect(calls.shots).toHaveLength(4);
  });

  it("waits for entrance animations to settle before it takes a screenshot", async () => {
    const session = await startSession();
    await session.step("one", async () => undefined, immediately);
    expect(calls.order.slice(0, 2)).toEqual(["settle", "shot"]);
  });

  it("records a blocked step and goes on, skipping a step that depends on it", async () => {
    const session = await startSession();
    await session.step(
      "open-menu",
      async () => {
        throw new UnreachableControlError("covered", 'div[data-testid="toast"]', "covered");
      },
      immediately,
    );
    await session.step("pick-item", async () => undefined, immediately, { dependsOn: ["open-menu"] });
    await session.step("unrelated", async () => undefined, immediately);
    const run = await session.finish("blocked", null);
    expect(run.steps.map((s) => s.outcome)).toEqual(["blocked", "skipped", "ok"]);
    expect(run.steps[0].coveredBy).toBe('div[data-testid="toast"]');
    expect(run.steps[1].notes.join(" ")).toContain("open-menu");
  });

  it("skips a dependent step without running its inputs, and names an unknown dependency", async () => {
    const session = await startSession();
    await session.step(
      "open-menu",
      async () => {
        throw new UnreachableControlError("offscreen", null, "offscreen");
      },
      immediately,
    );
    const act = vi.fn(async () => undefined);
    await session.step("pick-item", act, immediately, { dependsOn: ["open-menu"] });
    expect(act).not.toHaveBeenCalled();
    await expect(session.step("later", act, immediately, { dependsOn: ["no-such-step"] })).rejects.toThrow("no-such-step");
    expect(act).not.toHaveBeenCalled();
  });

  it("reads the layout shift once per step on every path that takes a screenshot", async () => {
    const session = await startSession();
    await session.step("fine", async () => undefined, immediately);
    await session.step(
      "blocked",
      async () => {
        throw new UnreachableControlError("covered", "div.toast", "covered");
      },
      immediately,
    );
    await session.step("dependent", async () => undefined, immediately, { dependsOn: ["blocked"] });
    await expect(
      session.step(
        "silent",
        async () => undefined,
        async () => {
          throw new Error("never appeared");
        },
      ),
    ).rejects.toThrow("never appeared");
    expect(calls.shiftReads).toBe(4);
  });

  it("records a step whose feedback never appears as no-feedback, with its screenshot, and rethrows", async () => {
    const session = await startSession();
    await expect(
      session.step(
        "silent",
        async () => undefined,
        async () => {
          throw new Error("never appeared");
        },
      ),
    ).rejects.toThrow("never appeared");
    const run = await session.finish("error", null);
    expect(run.steps[0].outcome).toBe("no-feedback");
    expect(calls.shots).toContain(path.join("m", "latest", "gm-first-run", "desktop-1920", "gm", "01-silent.png"));
  });

  it("marks an unexpected failure truthfully, writes its screenshot, and rethrows", async () => {
    const session = await startSession();
    await expect(
      session.step(
        "boom",
        async () => {
          throw new Error("the page closed");
        },
        immediately,
      ),
    ).rejects.toThrow("the page closed");
    const run = await session.finish("error", null);
    expect(run.steps[0].outcome).toBe("blocked");
    expect(run.steps[0].notes.join(" ")).toContain("the page closed");
    expect(calls.shots).toHaveLength(1);
    expect(run.steps[0].file).toBe("01-boom.png");
  });

  it("skips a touch drag where the engine has no gestures, with a note", async () => {
    const session = await startSession("ipad-landscape");
    const act = vi.fn(async (io: WalkInput) => io.drag(stubField(), stubField()));
    await session.step("drag-card", act, immediately);
    const run = await session.finish("complete", null);
    expect(run.steps[0].outcome).toBe("skipped");
    expect(run.steps[0].notes).toContain("touch-drag not available on webkit");
    expect(calls.taps).toEqual([]);
  });

  it("clears a field on a touch profile with a tap near its right edge and Backspace presses only", async () => {
    const session = await startSession("android-tablet");
    await session.step("rename", async (io) => io.typeInto(stubField(), "ab", { replace: true }), immediately);
    const run = await session.finish("complete", null);
    expect(calls.taps).toEqual([[204, 1020]]);
    expect(calls.keys).toEqual(["Backspace", "Backspace", "Backspace"]);
    expect(calls.typed).toEqual(["ab"]);
    expect(run.steps[0].keyboard?.covered).toBe(true);
    expect(run.steps[0].extraFiles).toEqual(["01-rename-keyboard.png"]);
    expect(calls.shots.some((p) => p.endsWith("01-rename-keyboard.png"))).toBe(true);
  });

  it("rejects a shortcut key on a touch profile and accepts Enter and Backspace", async () => {
    const session = await startSession("android-tablet");
    await session.step("confirm", async (io) => io.press("Enter"), immediately);
    await expect(session.step("shortcut", async (io) => io.press("ControlOrMeta+A"), immediately)).rejects.toThrow("no shortcut keys");
    expect(calls.keys).toEqual(["Enter"]);
  });
});
