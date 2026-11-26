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
import { mediaDir, medianMs, resolveWalkLabel, stepFileName } from "./records";
import type { RunRecord } from "./records";
import { walkProfile } from "./profiles";
import { WalkSession } from "./session";

/** Screenshot paths the stub page wrote. */
let shots: string[] = [];

/**
 * Builds a page stub that satisfies the session's reads and records its screenshots.
 * @returns The stub, typed as a page.
 * @example
 * ```ts
 * const page = stubPage();
 * ```
 */
function stubPage(): Page {
  const body = { waitFor: async () => undefined } as unknown as Locator;
  return {
    locator: () => body,
    screenshot: async (options: { path: string }) => {
      shots.push(options.path);
      return Buffer.alloc(0);
    },
    evaluate: async () => ({ supported: false, sum: 0 }),
  } as unknown as Page;
}

/**
 * Starts a session over the stub page under the shared media root.
 * @returns The started session.
 * @example
 * ```ts
 * const session = await startSession();
 * ```
 */
async function startSession(): Promise<WalkSession> {
  const session = new WalkSession({
    page: stubPage(),
    profile: walkProfile("desktop-1920", {}),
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
  shots = [];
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
    expect(shots).toHaveLength(4);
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
});
